import { Redis, type RedisOptions } from "ioredis";
import {
  type AppConfig,
  type Logger,
  REDIS_HEALTHCHECK_TIMEOUT_MS,
  REDIS_PRODUCER_COMMAND_TIMEOUT_MS,
} from "@pra/shared";

export type RedisConfig = Pick<AppConfig, "REDIS_URL">;

export interface CreateRedisConnectionOptions {
  /** Whether ioredis queues commands while disconnected. Producers in the API set this to false to fail fast. */
  enableOfflineQueue?: boolean | undefined;
  /** Per-command timeout in ms. Omit for BullMQ workers that run long blocking commands. */
  commandTimeoutMs?: number | undefined;
  /** Defer opening the TCP socket until the first command. */
  lazyConnect?: boolean | undefined;
  /** Optional logger for connection errors. */
  logger?: Logger | undefined;
}

/**
 * Builds BullMQ-compatible `ioredis` options (`maxRetriesPerRequest: null`).
 */
export function buildRedisOptions(options?: CreateRedisConnectionOptions): RedisOptions {
  const redisOptions: RedisOptions = {
    // BullMQ requires `maxRetriesPerRequest: null` so blocking worker commands do not fail after retries.
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    enableOfflineQueue: options?.enableOfflineQueue ?? true,
    connectTimeout: REDIS_PRODUCER_COMMAND_TIMEOUT_MS,
    lazyConnect: options?.lazyConnect ?? false,
  };

  if (options?.commandTimeoutMs !== undefined) {
    redisOptions.commandTimeout = options.commandTimeoutMs;
  }

  return redisOptions;
}

/**
 * Creates a configured `ioredis` connection for BullMQ queues, workers, or readiness probes.
 */
export function createRedisConnection(
  config: RedisConfig,
  options?: CreateRedisConnectionOptions,
): Redis {
  const connection = new Redis(config.REDIS_URL, buildRedisOptions(options));

  connection.on("error", (error: Error) => {
    options?.logger?.error({ err: error }, "Redis connection error");
  });

  return connection;
}

/**
 * Creates a fail-fast Redis connection intended for API producers (webhook enqueue and `/readyz`).
 */
export function createProducerRedisConnection(config: RedisConfig, logger?: Logger): Redis {
  return createRedisConnection(config, {
    enableOfflineQueue: false,
    commandTimeoutMs: REDIS_PRODUCER_COMMAND_TIMEOUT_MS,
    logger,
  });
}

/**
 * Verifies Redis connectivity within a bounded timeout.
 */
export async function pingRedis(
  connection: Redis,
  timeoutMs: number = REDIS_HEALTHCHECK_TIMEOUT_MS,
): Promise<void> {
  if (connection.status === "end") {
    throw new Error("Redis connection is closed");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      connection.ping(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Redis ping timed out"));
        }, timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gracefully closes an `ioredis` connection, falling back to `disconnect()` on error.
 */
export async function closeRedisConnection(connection: Redis): Promise<void> {
  if (connection.status === "end") {
    return;
  }

  try {
    await connection.quit();
  } catch {
    connection.disconnect();
  }
}
