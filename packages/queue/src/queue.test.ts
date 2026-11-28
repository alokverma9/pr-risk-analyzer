import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLogger,
  DEFAULT_JOB_ATTEMPTS,
  ERROR_CODES,
  QUEUE_DEFAULT_BACKOFF_DELAY_MS,
  QUEUE_NAMES,
  UpstreamError,
  ValidationError,
} from "@pra/shared";
import {
  buildPrAnalysisDefaultJobOptions,
  buildRedisOptions,
  closeRedisConnection,
  createPrAnalysisQueue,
  createProducerRedisConnection,
  createRedisConnection,
  enqueueAnalysis,
  parsePrAnalysisJob,
  pingRedis,
  PR_ANALYSIS_JOB_NAME,
  type PrAnalysisQueue,
} from "./index.js";

describe("queue schemas, options, connection helpers, and enqueue", () => {
  const createdConnections: Redis[] = [];

  afterEach(async () => {
    for (const conn of createdConnections.splice(0)) {
      conn.disconnect();
    }
    vi.useRealTimers();
    await Promise.resolve();
  });

  it("validates pr-analysis job payloads with zod", () => {
    const runId = randomUUID();
    expect(parsePrAnalysisJob({ runId })).toEqual({ runId });

    expect(() => parsePrAnalysisJob({})).toThrow(ValidationError);
    expect(() => parsePrAnalysisJob({ runId: "not-a-uuid" })).toThrow(ValidationError);
    expect(() => parsePrAnalysisJob(null)).toThrow(ValidationError);
  });

  it("sets maxRetriesPerRequest: null on ioredis options as required by BullMQ", () => {
    expect(buildRedisOptions()).toMatchObject({
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
      lazyConnect: false,
    });

    expect(
      buildRedisOptions({
        enableOfflineQueue: false,
        commandTimeoutMs: 2_000,
        lazyConnect: true,
      }),
    ).toMatchObject({
      maxRetriesPerRequest: null,
      enableOfflineQueue: false,
      commandTimeout: 2_000,
      lazyConnect: true,
    });
  });

  it("creates lazy and producer Redis connections and wires error logging", () => {
    const logger = createLogger({ level: "silent" });
    const errorSpy = vi.spyOn(logger, "error");

    const conn = createRedisConnection(
      { REDIS_URL: "redis://127.0.0.1:6379" },
      { lazyConnect: true, logger },
    );
    createdConnections.push(conn);
    conn.emit("error", new Error("mock redis failure"));
    expect(errorSpy).toHaveBeenCalledTimes(1);

    const producer = createProducerRedisConnection({ REDIS_URL: "redis://127.0.0.1:6379" }, logger);
    createdConnections.push(producer);
    expect(producer.options.enableOfflineQueue).toBe(false);
    expect(producer.options.maxRetriesPerRequest).toBeNull();
  });

  it("pings Redis within timeout and rejects when closed or timed out", async () => {
    const okConn = {
      status: "ready",
      ping: vi.fn().mockResolvedValue("PONG"),
    } as unknown as Redis;
    await expect(pingRedis(okConn, 500)).resolves.toBeUndefined();

    const closedConn = { status: "end" } as unknown as Redis;
    await expect(pingRedis(closedConn, 500)).rejects.toThrow("Redis connection is closed");

    vi.useFakeTimers();
    const slowConn = {
      status: "ready",
      ping: vi.fn(() => new Promise<string>(() => undefined)),
    } as unknown as Redis;
    const pingPromise = pingRedis(slowConn, 200);
    const assertion = expect(pingPromise).rejects.toThrow("Redis ping timed out");
    await vi.advanceTimersByTimeAsync(200);
    await assertion;
  });

  it("closes Redis connections gracefully and falls back to disconnect on quit error", async () => {
    const closedQuit = vi.fn();
    const alreadyClosed = {
      status: "end",
      quit: closedQuit,
      disconnect: vi.fn(),
    } as unknown as Redis;
    await closeRedisConnection(alreadyClosed);
    expect(closedQuit).not.toHaveBeenCalled();

    const healthyQuit = vi.fn().mockResolvedValue("OK");
    const healthyDisconnect = vi.fn();
    const healthyConn = {
      status: "ready",
      quit: healthyQuit,
      disconnect: healthyDisconnect,
    } as unknown as Redis;
    await closeRedisConnection(healthyConn);
    expect(healthyQuit).toHaveBeenCalledTimes(1);
    expect(healthyDisconnect).not.toHaveBeenCalled();

    const brokenDisconnect = vi.fn();
    const brokenConn = {
      status: "ready",
      quit: vi.fn().mockRejectedValue(new Error("quit failed")),
      disconnect: brokenDisconnect,
    } as unknown as Redis;
    await closeRedisConnection(brokenConn);
    expect(brokenDisconnect).toHaveBeenCalledTimes(1);
  });

  it("builds bounded default job options and constructs a BullMQ queue", () => {
    expect(buildPrAnalysisDefaultJobOptions()).toEqual({
      attempts: DEFAULT_JOB_ATTEMPTS,
      backoff: {
        type: "exponential",
        delay: QUEUE_DEFAULT_BACKOFF_DELAY_MS,
      },
      removeOnComplete: {
        count: 1_000,
        age: 86_400,
      },
      removeOnFail: {
        count: 5_000,
      },
    });

    expect(buildPrAnalysisDefaultJobOptions(3).attempts).toBe(3);
    expect(QUEUE_NAMES.PR_ANALYSIS).toBe("pr-analysis");

    const conn = createRedisConnection(
      { REDIS_URL: "redis://127.0.0.1:6379" },
      { lazyConnect: true },
    );
    createdConnections.push(conn);
    const queue = createPrAnalysisQueue(conn, { attempts: 4 });
    expect(queue.name).toBe(QUEUE_NAMES.PR_ANALYSIS);
    expect(queue.opts.defaultJobOptions?.attempts).toBe(4);
    conn.disconnect();
  });

  it("enqueues validated payload with jobId equal to runId", async () => {
    const runId = randomUUID();
    const addMock = vi.fn().mockResolvedValue({ id: runId });
    const fakeQueue = { add: addMock } as unknown as PrAnalysisQueue;

    const jobId = await enqueueAnalysis(fakeQueue, runId);
    expect(jobId).toBe(runId);
    expect(addMock).toHaveBeenCalledWith(PR_ANALYSIS_JOB_NAME, { runId }, { jobId: runId });
  });

  it("falls back to runId when BullMQ returns no job id and maps queue failures to UpstreamError", async () => {
    const runId = randomUUID();
    const fakeQueueNoId = {
      add: vi.fn().mockResolvedValue({ id: undefined }),
    } as unknown as PrAnalysisQueue;
    await expect(enqueueAnalysis(fakeQueueNoId, runId)).resolves.toBe(runId);

    const fakeQueueDown = {
      add: vi.fn().mockRejectedValue(new Error("Connection is closed")),
    } as unknown as PrAnalysisQueue;

    await expect(enqueueAnalysis(fakeQueueDown, runId)).rejects.toMatchObject({
      name: UpstreamError.name,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      httpStatus: 503,
      retryable: true,
    });
  });

  it("rejects invalid runId before touching the queue", async () => {
    const addMock = vi.fn();
    const fakeQueue = { add: addMock } as unknown as PrAnalysisQueue;

    await expect(enqueueAnalysis(fakeQueue, "invalid-run-id")).rejects.toThrow(ValidationError);
    expect(addMock).not.toHaveBeenCalled();
  });

  it("times out hung enqueue calls and maps them to UpstreamError (503)", async () => {
    vi.useFakeTimers();
    const runId = randomUUID();
    const hangingQueue = {
      add: vi.fn(() => new Promise<never>(() => undefined)),
    } as unknown as PrAnalysisQueue;

    const promise = enqueueAnalysis(hangingQueue, runId, { timeoutMs: 250 });
    const assertion = expect(promise).rejects.toMatchObject({
      name: UpstreamError.name,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      httpStatus: 503,
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
  });
});
