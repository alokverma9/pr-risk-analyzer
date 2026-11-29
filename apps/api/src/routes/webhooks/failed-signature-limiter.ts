import type { Redis } from "ioredis";

export const FAILED_SIGNATURE_MAX_ATTEMPTS = 20;
export const FAILED_SIGNATURE_WINDOW_MS = 60_000;
const REDIS_KEY_PREFIX = "pra:webhook:sigfail:";

export interface FailedSignatureCheckResult {
  blocked: boolean;
  count: number;
  retryAfterSeconds: number;
}

export interface FailedSignatureLimiter {
  isBlocked(ip: string): Promise<FailedSignatureCheckResult>;
  recordFailure(ip: string): Promise<FailedSignatureCheckResult>;
}

export interface FailedSignatureLimiterOptions {
  redis?: Redis | undefined;
  maxAttempts?: number | undefined;
  windowMs?: number | undefined;
  now?: (() => number) | undefined;
}

function toRetryAfterSeconds(remainingMs: number): number {
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

/**
 * Tracks failed webhook signature attempts per IP over a fixed 1-minute window.
 * Uses Redis when configured so limits are shared across API replicas, with an
 * in-memory fallback for unit tests.
 */
export function createFailedSignatureLimiter(
  options: FailedSignatureLimiterOptions = {},
): FailedSignatureLimiter {
  const maxAttempts = options.maxAttempts ?? FAILED_SIGNATURE_MAX_ATTEMPTS;
  const windowMs = options.windowMs ?? FAILED_SIGNATURE_WINDOW_MS;
  const now = options.now ?? ((): number => Date.now());
  const redis = options.redis;

  if (redis !== undefined) {
    return {
      async isBlocked(ip: string): Promise<FailedSignatureCheckResult> {
        const key = `${REDIS_KEY_PREFIX}${ip}`;
        try {
          const [rawCount, rawTtl] = await Promise.all([redis.get(key), redis.pttl(key)]);
          const count = rawCount !== null ? Number.parseInt(rawCount, 10) : 0;
          const ttlMs = rawTtl > 0 ? rawTtl : windowMs;
          return {
            blocked: Number.isFinite(count) && count >= maxAttempts,
            count: Number.isFinite(count) ? count : 0,
            retryAfterSeconds: toRetryAfterSeconds(ttlMs),
          };
        } catch {
          return { blocked: false, count: 0, retryAfterSeconds: 0 };
        }
      },

      async recordFailure(ip: string): Promise<FailedSignatureCheckResult> {
        const key = `${REDIS_KEY_PREFIX}${ip}`;
        try {
          const count = await redis.incr(key);
          let ttlMs = await redis.pttl(key);
          if (count === 1 || ttlMs <= 0) {
            await redis.pexpire(key, windowMs);
            ttlMs = windowMs;
          }
          return {
            blocked: count > maxAttempts,
            count,
            retryAfterSeconds: toRetryAfterSeconds(ttlMs),
          };
        } catch {
          return { blocked: false, count: 0, retryAfterSeconds: 0 };
        }
      },
    };
  }

  const buckets = new Map<string, { count: number; resetAtMs: number }>();

  const getActiveBucket = (ip: string): { count: number; resetAtMs: number } | undefined => {
    const existing = buckets.get(ip);
    if (existing === undefined) {
      return undefined;
    }
    if (now() >= existing.resetAtMs) {
      buckets.delete(ip);
      return undefined;
    }
    return existing;
  };

  return {
    isBlocked(ip: string): Promise<FailedSignatureCheckResult> {
      const bucket = getActiveBucket(ip);
      if (bucket === undefined) {
        return Promise.resolve({ blocked: false, count: 0, retryAfterSeconds: 0 });
      }
      return Promise.resolve({
        blocked: bucket.count >= maxAttempts,
        count: bucket.count,
        retryAfterSeconds: toRetryAfterSeconds(bucket.resetAtMs - now()),
      });
    },

    recordFailure(ip: string): Promise<FailedSignatureCheckResult> {
      const currentTime = now();
      let bucket = getActiveBucket(ip);
      if (bucket === undefined) {
        bucket = { count: 0, resetAtMs: currentTime + windowMs };
        buckets.set(ip, bucket);
      }
      bucket.count += 1;
      return Promise.resolve({
        blocked: bucket.count > maxAttempts,
        count: bucket.count,
        retryAfterSeconds: toRetryAfterSeconds(bucket.resetAtMs - currentTime),
      });
    },
  };
}
