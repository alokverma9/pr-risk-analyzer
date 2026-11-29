import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  createDb,
  deliveries,
  installations,
  pullRequests,
  repositories,
  runs,
  type Database,
} from "@pra/db";
import { DiffTooLargeError, type GithubInstallationClient } from "@pra/github";
import type { RiskScorer } from "@pra/llm";
import {
  closeRedisConnection,
  createPrAnalysisQueue,
  createProducerRedisConnection,
  enqueueAnalysis,
  type PrAnalysisDlqPayload,
  type PrAnalysisQueue,
} from "@pra/queue";
import { createLogger, ERROR_CODES, loadConfig, NotFoundError, UpstreamError } from "@pra/shared";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import type { Job } from "bullmq";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runRetention } from "./maintenance/retention.js";
import { runSweeper } from "./maintenance/sweeper.js";
import { createAnalyzePrProcessor } from "./processors/analyze-pr.js";
import { startWorkerRuntime, type WorkerRuntime } from "./worker.js";

const DB_PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/db",
);
const WORKER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PEM_KIND = "RSA PRIVATE KEY";
const TEST_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-api-key-body",
  `-----END ${PEM_KIND}-----`,
].join("\n");

function makeConfig(databaseUrl: string, redisUrl: string, overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    WORKER_HTTP_PORT: "9101",
    PUBLIC_BASE_URL: "http://localhost:3000",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    METRICS_TOKEN: "test-metrics-token",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
    JOB_ATTEMPTS: "2",
    WORKER_CONCURRENCY: "2",
    ...overrides,
  });
}

const EMPTY_TAR_GZ = zlib.gzipSync(Buffer.alloc(1024));

function makeMockGithubClient(
  overrides: Partial<GithubInstallationClient> = {},
): GithubInstallationClient {
  return {
    getPullRequest: vi.fn(),
    compareDiff: vi.fn().mockResolvedValue({
      diff: "diff --git a/src/a.ts b/src/a.ts\n+export const x = 1;\n",
      byteLength: 52,
    }),
    listPullFiles: vi.fn().mockResolvedValue([]),
    downloadTarballStream: vi
      .fn()
      .mockImplementation(() => Promise.resolve(Readable.from([EMPTY_TAR_GZ]))),
    getFileContent: vi.fn(),
    listIssueComments: vi.fn().mockResolvedValue([]),
    createIssueComment: vi.fn().mockResolvedValue({ id: 999 }),
    updateIssueComment: vi.fn(),
    ...overrides,
  };
}

function makeMockRiskScorer(): RiskScorer {
  return {
    provider: "anthropic",
    score: vi.fn().mockResolvedValue({
      assessment: {
        schemaVersion: 1,
        score: 25,
        level: "low",
        confidence: 0.85,
        summary: "Low risk change.",
        categories: {
          architectural: { score: 20, reasons: [] },
          breaking_change: { score: 10, reasons: [] },
          test_coverage: { score: 30, reasons: [] },
          security_sensitive: { score: 10, reasons: [] },
        },
        reasons: [],
        recommendations: [],
      },
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalCostUsd: "0.001050",
    }),
  };
}

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs = 15_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${String(timeoutMs)}ms`);
}

describe("worker pipeline & reliability integration (Postgres + Redis)", () => {
  let pgContainer: StartedPostgreSqlContainer;
  let redisContainer: StartedRedisContainer;
  let pgUri: string;
  let redisUri: string;
  let database: Database;
  let db: Database["client"];
  let redisConn: ReturnType<typeof createProducerRedisConnection>;
  let queue: PrAnalysisQueue;
  const runtimes: WorkerRuntime[] = [];

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pgUri = pgContainer.getConnectionUri();
    redisUri = redisContainer.getConnectionUrl();

    const prismaBin = path.resolve(DB_PACKAGE_ROOT, "node_modules/.bin/prisma");
    execFileSync(prismaBin, ["migrate", "deploy"], {
      cwd: DB_PACKAGE_ROOT,
      env: { ...process.env, DATABASE_URL: pgUri },
      stdio: "pipe",
    });

    database = createDb({ DATABASE_URL: pgUri });
    db = database.client;
    redisConn = createProducerRedisConnection({ REDIS_URL: redisUri });
    queue = createPrAnalysisQueue(redisConn, { attempts: 2 });
  }, 120_000);

  afterAll(async () => {
    await Promise.all(runtimes.splice(0).map((rt) => rt.shutdown(3_000)));
    await queue.close();
    await closeRedisConnection(redisConn);
    await database.disconnect();
    await Promise.all([pgContainer.stop(), redisContainer.stop()]);
  });

  beforeEach(async () => {
    await db.$executeRaw`TRUNCATE TABLE llm_usage, risk_assessments, impact_findings, analysis_runs, pull_requests, webhook_deliveries, repositories, installations RESTART IDENTITY CASCADE`;
    await redisConn.flushall();
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((rt) => rt.shutdown(3_000)));
  });

  async function seedRun(
    options: {
      headSha?: string;
      latestHeadSha?: string;
      baseSha?: string;
    } = {},
  ) {
    const installationId = 1001n;
    const repositoryId = 2002n;
    const headSha = options.headSha ?? "a".repeat(40);
    const latestHeadSha = options.latestHeadSha ?? headSha;
    const baseSha = options.baseSha ?? "b".repeat(40);

    await installations.upsert(db, {
      id: installationId,
      accountLogin: "acme",
      accountType: "Organization",
    });
    await repositories.upsert(db, {
      id: repositoryId,
      installationId,
      fullName: "acme/widget",
      defaultBranch: "main",
      isPrivate: false,
    });
    const pr = await pullRequests.upsert(db, {
      repositoryId,
      number: 1,
      title: "Test PR",
      authorLogin: "dev",
      baseRef: "main",
      headRef: "feat/test",
      latestHeadSha,
      state: "open",
      isDraft: false,
    });
    const { run } = await runs.createIfAbsent(db, {
      pullRequestId: pr.id,
      repositoryId,
      headSha,
      baseSha,
      analyzerVersion: "0.1.0",
    });

    return { installationId, repositoryId, pr, run };
  }

  it("enforces CAS single-winner under concurrent duplicate job invocations", async () => {
    const { run } = await seedRun();
    const compareDiff = vi.fn().mockResolvedValue({ diff: "diff --git a/a b/a\n", byteLength: 18 });
    const client = makeMockGithubClient({ compareDiff });
    const processor = createAnalyzePrProcessor({
      db,
      getInstallationClient: () => Promise.resolve(client),
      maxDiffBytes: 1_048_576,
      logger: createLogger({ level: "silent" }),
    });

    const fakeJob = {
      id: run.id,
      data: { runId: run.id },
      attemptsMade: 0,
      attemptsStarted: 1,
      stalledCounter: 0,
    } as unknown as Job;

    await Promise.all(Array.from({ length: 10 }, () => processor(fakeJob)));

    expect(compareDiff).toHaveBeenCalledTimes(1);
    const updated = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(updated.status).toBe("succeeded");
    expect(updated.attempt).toBe(1);
    const timings = updated.stageTimings as Record<string, number> | null;
    expect(typeof timings?.fetch_diff).toBe("number");
  });

  it("retries transient 502 errors with backoff and succeeds on second attempt", async () => {
    const { run } = await seedRun();
    let calls = 0;
    const client = makeMockGithubClient({
      compareDiff: vi.fn().mockImplementation(() => {
        calls += 1;
        if (calls === 1) {
          return Promise.reject(
            new UpstreamError("GitHub 502", { httpStatus: 502, retryable: true }),
          );
        }
        return Promise.resolve({ diff: "diff --git a/a b/a\n", byteLength: 18 });
      }),
    });

    const runtime = await startWorkerRuntime({
      config: makeConfig(pgUri, redisUri),
      db: database,
      logger: createLogger({ level: "silent" }),
      getInstallationClient: () => Promise.resolve(client),
      riskScorer: makeMockRiskScorer(),
      enableHealthServer: false,
      enableMaintenanceWorker: false,
    });
    runtimes.push(runtime);

    await runtime.analysisQueue.add(
      "analyze-pr",
      { runId: run.id },
      { jobId: run.id, attempts: 2, backoff: { type: "fixed", delay: 50 } },
    );

    await waitForCondition(async () => {
      const row = await db.analysisRun.findUnique({ where: { id: run.id } });
      return row?.status === "succeeded";
    });

    const finalRun = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(finalRun.attempt).toBe(2);
    expect(calls).toBe(2);
  });

  it("fails permanent 404 errors immediately with UnrecoverableError and routes to DLQ", async () => {
    const { run } = await seedRun();
    const client = makeMockGithubClient({
      compareDiff: vi.fn().mockRejectedValue(new NotFoundError("PR not found")),
    });

    const runtime = await startWorkerRuntime({
      config: makeConfig(pgUri, redisUri),
      db: database,
      logger: createLogger({ level: "silent" }),
      getInstallationClient: () => Promise.resolve(client),
      riskScorer: makeMockRiskScorer(),
      enableHealthServer: false,
      enableMaintenanceWorker: false,
    });
    runtimes.push(runtime);

    await enqueueAnalysis(runtime.analysisQueue, run.id);

    await waitForCondition(async () => {
      const row = await db.analysisRun.findUnique({ where: { id: run.id } });
      const dlqCount = await runtime.dlqQueue.getWaitingCount();
      return row?.status === "failed" && dlqCount === 1;
    });

    const failedRun = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failedRun.errorCode).toBe(ERROR_CODES.NOT_FOUND);
    expect(failedRun.attempt).toBe(1);

    const dlqJobs = await runtime.dlqQueue.getWaiting();
    expect(dlqJobs).toHaveLength(1);
    const dlqData = dlqJobs[0]?.data as PrAnalysisDlqPayload;
    expect(dlqData.runId).toBe(run.id);
    expect(dlqData.errorCode).toBe(ERROR_CODES.NOT_FOUND);
  });

  it("routes job to DLQ after all retry attempts are exhausted", async () => {
    const { run } = await seedRun();
    const client = makeMockGithubClient({
      compareDiff: vi
        .fn()
        .mockRejectedValue(new UpstreamError("GitHub 502", { httpStatus: 502, retryable: true })),
    });

    const runtime = await startWorkerRuntime({
      config: makeConfig(pgUri, redisUri),
      db: database,
      logger: createLogger({ level: "silent" }),
      getInstallationClient: () => Promise.resolve(client),
      riskScorer: makeMockRiskScorer(),
      enableHealthServer: false,
      enableMaintenanceWorker: false,
    });
    runtimes.push(runtime);

    await runtime.analysisQueue.add(
      "analyze-pr",
      { runId: run.id },
      { jobId: run.id, attempts: 2, backoff: { type: "fixed", delay: 50 } },
    );

    await waitForCondition(async () => {
      const row = await db.analysisRun.findUnique({ where: { id: run.id } });
      const dlqCount = await runtime.dlqQueue.getWaitingCount();
      return row?.status === "failed" && dlqCount === 1;
    });

    const failedRun = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(failedRun.errorCode).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
    expect(failedRun.attempt).toBe(2);
  });

  it("marks stale-head runs as superseded without calling GitHub, and skips diff_too_large", async () => {
    const stale = await seedRun({
      headSha: "1".repeat(40),
      latestHeadSha: "2".repeat(40),
    });

    const getClientSpy = vi.fn();
    const staleProcessor = createAnalyzePrProcessor({
      db,
      getInstallationClient: getClientSpy,
      maxDiffBytes: 1_048_576,
      logger: createLogger({ level: "silent" }),
    });

    await staleProcessor({
      id: stale.run.id,
      data: { runId: stale.run.id },
      attemptsMade: 0,
      attemptsStarted: 1,
      stalledCounter: 0,
    } as unknown as Job);

    expect(getClientSpy).not.toHaveBeenCalled();
    const supersededRun = await db.analysisRun.findUniqueOrThrow({ where: { id: stale.run.id } });
    expect(supersededRun.status).toBe("superseded");

    const { run: largeRun } = await runs.createIfAbsent(db, {
      pullRequestId: stale.pr.id,
      repositoryId: stale.repositoryId,
      headSha: "2".repeat(40),
      baseSha: "b".repeat(40),
      analyzerVersion: "0.1.0",
    });

    const tooLargeClient = makeMockGithubClient({
      compareDiff: vi.fn().mockRejectedValue(new DiffTooLargeError("too large")),
      listPullFiles: vi
        .fn()
        .mockResolvedValue([
          { filename: "huge.ts", status: "modified", additions: 999, deletions: 0, changes: 999 },
        ]),
    });

    const largeProcessor = createAnalyzePrProcessor({
      db,
      getInstallationClient: () => Promise.resolve(tooLargeClient),
      maxDiffBytes: 1_048_576,
      logger: createLogger({ level: "silent" }),
    });

    await largeProcessor({
      id: largeRun.id,
      data: { runId: largeRun.id },
      attemptsMade: 0,
      attemptsStarted: 1,
      stalledCounter: 0,
    } as unknown as Job);

    const skippedRun = await db.analysisRun.findUniqueOrThrow({ where: { id: largeRun.id } });
    expect(skippedRun.status).toBe("skipped");
    expect(skippedRun.skipReason).toBe("diff_too_large");
  });

  it("sweeper re-enqueues orphaned queued runs and retention nulls/deletes expired deliveries", async () => {
    const { run } = await seedRun();
    const oldDate = new Date(Date.now() - 5 * 60_000);
    await db.analysisRun.update({
      where: { id: run.id },
      data: { queuedAt: oldDate, enqueuedAt: null },
    });

    const log = createLogger({ level: "silent" });
    const sweepRes = await runSweeper(db, queue, log);
    expect(sweepRes).toEqual({ scanned: 1, reEnqueued: 1 });

    const job = await queue.getJob(run.id);
    expect(job).toBeDefined();
    const updatedRun = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(updatedRun.enqueuedAt).not.toBeNull();

    const now = new Date();
    const dayMs = 86_400_000;
    const recentId = randomUUID();
    const payloadExpiredId = randomUUID();
    const deliveryExpiredId = randomUUID();

    for (const [id, ageDays] of [
      [recentId, 5],
      [payloadExpiredId, 35],
      [deliveryExpiredId, 95],
    ] as const) {
      await deliveries.insertIfAbsent(db, {
        deliveryId: id,
        event: "pull_request",
        payloadSha256: createHash("sha256").update(id).digest("hex"),
        payload: { hello: id },
      });
      await db.webhookDelivery.update({
        where: { deliveryId: id },
        data: { receivedAt: new Date(now.getTime() - ageDays * dayMs) },
      });
    }

    const retRes = await runRetention(db, log, { now: () => now });
    expect(retRes.nulledPayloads).toBe(2);
    expect(retRes.deletedDeliveries).toBe(1);

    const recent = await db.webhookDelivery.findUnique({ where: { deliveryId: recentId } });
    const nulled = await db.webhookDelivery.findUnique({ where: { deliveryId: payloadExpiredId } });
    const deleted = await db.webhookDelivery.findUnique({
      where: { deliveryId: deliveryExpiredId },
    });

    expect(recent?.payload).toEqual({ hello: recentId });
    expect(nulled?.payload).toBeNull();
    expect(deleted).toBeNull();
  });

  it("drains active jobs gracefully on shutdown before closing", async () => {
    const { run } = await seedRun();
    let markJobStarted!: () => void;
    const jobStarted = new Promise<void>((resolve) => {
      markJobStarted = resolve;
    });

    const client = makeMockGithubClient({
      compareDiff: vi.fn().mockImplementation(async () => {
        markJobStarted();
        await new Promise((resolve) => setTimeout(resolve, 250));
        return { diff: "diff --git a/a b/a\n", byteLength: 18 };
      }),
    });

    const runtime = await startWorkerRuntime({
      config: makeConfig(pgUri, redisUri),
      db: database,
      logger: createLogger({ level: "silent" }),
      getInstallationClient: () => Promise.resolve(client),
      riskScorer: makeMockRiskScorer(),
      enableHealthServer: false,
      enableMaintenanceWorker: false,
    });
    runtimes.push(runtime);

    await enqueueAnalysis(runtime.analysisQueue, run.id);
    await jobStarted;

    // Begin graceful shutdown while job is still running
    await runtime.shutdown(5_000);

    const finished = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(finished.status).toBe("succeeded");
  });

  it("recovers and completes a job exactly once after SIGKILL mid-job", async () => {
    const { run } = await seedRun();
    await enqueueAnalysis(queue, run.id);

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      WORKER_HTTP_PORT: "9101",
      PUBLIC_BASE_URL: "http://localhost:3000",
      DATABASE_URL: pgUri,
      REDIS_URL: redisUri,
      GITHUB_APP_ID: "123456",
      GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
      GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
      GITHUB_CLIENT_ID: "Iv1.testclientid",
      GITHUB_CLIENT_SECRET: "test-client-secret",
      METRICS_TOKEN: "test-metrics-token",
      ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
    };

    const harnessPath = path.resolve(WORKER_ROOT, "src/test/crash-worker-harness.ts");
    const child = spawn(process.execPath, ["--import", "tsx", harnessPath], {
      cwd: WORKER_ROOT,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("Crash harness did not claim job in time"));
      }, 15_000);

      child.stdout.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("CLAIMED")) {
          clearTimeout(timer);
          resolve();
        }
      });

      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Crash harness exited unexpectedly with code ${String(code)}`));
      });
    });

    // Simulate hard crash (kill -9) mid-job
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      child.on("exit", () => {
        resolve();
      });
    });

    const midCrash = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(midCrash.status).toBe("running");
    expect(midCrash.attempt).toBe(1);

    // Start replacement worker with short lock/stalled intervals for fast recovery
    const compareDiff = vi.fn().mockResolvedValue({ diff: "diff --git a/a b/a\n", byteLength: 18 });
    const replacement = await startWorkerRuntime({
      config: makeConfig(pgUri, redisUri),
      db: database,
      logger: createLogger({ level: "silent" }),
      getInstallationClient: () => Promise.resolve(makeMockGithubClient({ compareDiff })),
      riskScorer: makeMockRiskScorer(),
      lockDurationMs: 1_500,
      stalledIntervalMs: 500,
      maxStalledCount: 2,
      enableHealthServer: false,
      enableMaintenanceWorker: false,
    });
    runtimes.push(replacement);

    await waitForCondition(async () => {
      const row = await db.analysisRun.findUnique({ where: { id: run.id } });
      return row?.status === "succeeded";
    }, 15_000);

    const recovered = await db.analysisRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(recovered.status).toBe("succeeded");
    expect(recovered.attempt).toBe(2);
    expect(compareDiff).toHaveBeenCalledTimes(1);
  }, 30_000);
});
