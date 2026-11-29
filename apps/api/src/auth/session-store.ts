import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import { z } from "zod";
import { fromApiId, toApiId } from "@pra/db";

export const SESSION_COOKIE_NAME = "__Host-session";
export const OAUTH_COOKIE_NAME = "__Host-oauth";
const SESSION_KEY_PREFIX = "session:";

const storedSessionSchema = z.object({
  userId: z.string().min(1),
  login: z.string().min(1),
  avatarUrl: z.url(),
  repoIds: z.array(z.string().regex(/^\d+$/)),
});

export interface CreateSessionInput {
  userId: string;
  login: string;
  avatarUrl: string;
  repoIds: readonly bigint[];
}

export interface DashboardSession {
  sessionId: string;
  userId: string;
  login: string;
  avatarUrl: string;
  repoIds: readonly bigint[];
}

export interface SessionStore {
  create(input: CreateSessionInput, ttlSeconds: number): Promise<string>;
  get(sessionId: string): Promise<DashboardSession | null>;
  delete(sessionId: string): Promise<void>;
}

/**
 * Generates an opaque 256-bit random session identifier.
 */
export function generateSessionId(): string {
  return randomBytes(32).toString("base64url");
}

function sessionKey(sessionId: string): string {
  return `${SESSION_KEY_PREFIX}${sessionId}`;
}

function serializeSession(input: CreateSessionInput): string {
  return JSON.stringify({
    userId: input.userId,
    login: input.login,
    avatarUrl: input.avatarUrl,
    repoIds: input.repoIds.map((id) => toApiId(id)),
  });
}

function deserializeSession(sessionId: string, raw: string): DashboardSession | null {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = storedSessionSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return null;
  }

  return {
    sessionId,
    userId: parsed.data.userId,
    login: parsed.data.login,
    avatarUrl: parsed.data.avatarUrl,
    repoIds: parsed.data.repoIds.map((id) => fromApiId(id)),
  };
}

/**
 * Creates a Redis-backed session store with absolute TTL expiration.
 */
export function createRedisSessionStore(redis: Redis): SessionStore {
  return {
    async create(input: CreateSessionInput, ttlSeconds: number): Promise<string> {
      const sessionId = generateSessionId();
      await redis.set(sessionKey(sessionId), serializeSession(input), "EX", ttlSeconds);
      return sessionId;
    },

    async get(sessionId: string): Promise<DashboardSession | null> {
      if (sessionId.length === 0) {
        return null;
      }
      const raw = await redis.get(sessionKey(sessionId));
      if (raw === null) {
        return null;
      }
      return deserializeSession(sessionId, raw);
    },

    async delete(sessionId: string): Promise<void> {
      if (sessionId.length === 0) {
        return;
      }
      await redis.del(sessionKey(sessionId));
    },
  };
}

/**
 * Creates an in-memory session store for unit tests.
 */
export function createInMemorySessionStore(now: () => number = () => Date.now()): SessionStore {
  const entries = new Map<string, { raw: string; expiresAtMs: number }>();

  return {
    async create(input: CreateSessionInput, ttlSeconds: number): Promise<string> {
      await Promise.resolve();
      const sessionId = generateSessionId();
      entries.set(sessionId, {
        raw: serializeSession(input),
        expiresAtMs: now() + ttlSeconds * 1000,
      });
      return sessionId;
    },

    async get(sessionId: string): Promise<DashboardSession | null> {
      await Promise.resolve();
      const entry = entries.get(sessionId);
      if (entry === undefined) {
        return null;
      }
      if (now() >= entry.expiresAtMs) {
        entries.delete(sessionId);
        return null;
      }
      return deserializeSession(sessionId, entry.raw);
    },

    async delete(sessionId: string): Promise<void> {
      await Promise.resolve();
      entries.delete(sessionId);
    },
  };
}
