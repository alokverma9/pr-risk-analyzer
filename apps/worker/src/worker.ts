import { runs, type Database } from "@pra/db";
import { cleanupStaleTempDirs, createGithubApp, type GithubInstallationClient } from "@pra/github";
import { createRiskScorer, type RiskScorer } from "@pra/llm";
import {
  closeRedisConnection,
  createMaintenanceQueue,
  createPrAnalysisDlqQueue,
  createPrAnalysisQueue,
  createRedisConnection,
  enqueueDlq,
  pingRedis,
  registerMaintenanceSchedules,
  type MaintenanceQueue,
  type PrAnalysisDlqQueue,
  type PrAnalysisQueue,
} from "@pra/queue";
import {
  type AppConfig,
  createMetricsRegistry,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  type Logger,
  type MetricsRegistry,
  QUEUE_NAMES,
  WORKER_LOCK_DURATION_MS,
  WORKER_MAX_STALLED_COUNT,
  WORKER_STALLED_INTERVAL_MS,
} from "@pra/shared";
import { UnrecoverableError, Worker, type Job } from "bullmq";
import { classifyJobError } from "./errors.js";
import { startHealthServer, type HealthServerHandle } from "./health-server.js";
import { createMaintenanceProcessor } from "./maintenance/processor.js";
import { postNoticeCommentIfAllowed } from "./pipeline/post-comment.js";
import type { PipelineStage } from "./pipeline/types.js";
import { createAnalyzePrProcessor } from "./processors/analyze-pr.js";

export interface StartWorkerOptions {
  config: AppConfig;
  db: Database;
  logger: Logger;
  getInstallationClient?:
    ((installationId: bigint) => Promise<GithubInstallationClient>) | undefined;
  riskScorer?: RiskScorer | undefined;
  stages?: readonly PipelineStage[] | undefined;
  lockDurationMs?: number | undefined;
  stalledIntervalMs?: number | undefined;
  maxStalledCount?: number | undefined;
  jobTimeoutMs?: number | undefined;
  sweeperIntervalMs?: number | undefined;
  retentionIntervalMs?: number | undefined;
  enableHealthServer?: boolean | undefined;
  enableMaintenanceWorker?: boolean | undefined;
  metrics?: MetricsRegistry | undefined;
  now?: (() => Date) | undefined;
}

export interface WorkerRuntime {
  analysisWorker: Worker;
  maintenanceWorker: Worker | null;
  analysisQueue: PrAnalysisQueue;
  dlqQueue: PrAnalysisDlqQueue;
  maintenanceQueue: MaintenanceQueue | null;
  healthServer: HealthServerHandle | null;
  metrics: MetricsRegistry;
  shutdown(timeoutMs?: number): Promise<void>;
}

async function refreshQueueDepthMetrics(
  analysisQueue: PrAnalysisQueue,
  dlqQueue: PrAnalysisDlqQueue,
  metrics: MetricsRegistry,
): Promise<void> {
  const [analysisCounts, dlqCounts] = await Promise.all([
    analysisQueue.getJobCounts("waiting", "active", "delayed", "failed"),
    dlqQueue.getJobCounts("waiting", "delayed", "failed"),
  ]);

  for (const state of ["waiting", "active", "delayed", "failed"] as const) {
    metrics.queueDepth.set({ queue: QUEUE_NAMES.PR_ANALYSIS, state }, analysisCounts[state] ?? 0);
  }

  const dlqTotal = (dlqCounts.waiting ?? 0) + (dlqCounts.delayed ?? 0) + (dlqCounts.failed ?? 0);
  metrics.dlqDepth.set(dlqTotal);
}

/**
 * Starts the BullMQ workers, maintenance scheduler, and health HTTP server.
 */
export async function startWorkerRuntime(options: StartWorkerOptions): Promise<WorkerRuntime> {
  const { config, db, logger } = options;
  const nowFn = options.now ?? (() => new Date());
  const metrics = options.metrics ?? createMetricsRegistry();

  const githubApp =
    options.getInstallationClient === undefined
      ? createGithubApp({
          appId: config.GITHUB_APP_ID,
          privateKey: config.GITHUB_APP_PRIVATE_KEY,
          maxDiffBytes: config.MAX_DIFF_BYTES,
          logger,
          metrics: {
            onRequest: (m) => {
              metrics.githubApiRequestsTotal.inc({
                route: m.route,
                status: String(m.status),
              });
            },
            onRateLimit: (m) => {
              metrics.githubRateLimitRemaining.set(m.remaining);
            },
          },
        })
      : undefined;

  const getInstallationClient =
    options.getInstallationClient ??
    ((installationId: bigint) => {
      if (githubApp === undefined) {
        throw new Error("GitHub App client is not initialized");
      }
      return githubApp.getInstallationClient(Number(installationId));
    });

  const queueRedis = createRedisConnection(config, { logger });
  const analysisWorkerRedis = createRedisConnection(config, { logger });
  const maintenanceWorkerRedis =
    options.enableMaintenanceWorker === false ? null : createRedisConnection(config, { logger });

  const analysisQueue = createPrAnalysisQueue(queueRedis, { attempts: config.JOB_ATTEMPTS });
  const dlqQueue = createPrAnalysisDlqQueue(queueRedis);
  const maintenanceQueue =
    options.enableMaintenanceWorker === false ? null : createMaintenanceQueue(queueRedis);

  if (maintenanceQueue !== null) {
    await registerMaintenanceSchedules(maintenanceQueue, {
      sweeperIntervalMs: options.sweeperIntervalMs,
      retentionIntervalMs: options.retentionIntervalMs,
    });
  }

  const removedStaleDirs = await cleanupStaleTempDirs();
  if (removedStaleDirs > 0) {
    logger.info({ removedStaleDirs }, "Cleaned up stale worker temp directories");
  }

  const riskScorer =
    options.riskScorer ??
    createRiskScorer({
      provider: config.LLM_PROVIDER,
      model: config.LLM_MODEL,
      maxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS,
      anthropicApiKey: config.ANTHROPIC_API_KEY,
      opencodeApiKey: config.OPENCODE_API_KEY,
      opencodeBaseUrl: config.OPENCODE_BASE_URL,
    });

  const processAnalyzePr = createAnalyzePrProcessor({
    db: db.client,
    getInstallationClient,
    maxDiffBytes: config.MAX_DIFF_BYTES,
    maxTarballMb: config.MAX_TARBALL_MB,
    maxGraphFiles: config.MAX_GRAPH_FILES,
    impactMaxDepth: config.IMPACT_MAX_DEPTH,
    impactMaxNodes: config.IMPACT_MAX_NODES,
    llmMaxInputTokens: config.LLM_MAX_INPUT_TOKENS,
    repoDailyTokenBudget: config.REPO_DAILY_TOKEN_BUDGET,
    publicBaseUrl: config.PUBLIC_BASE_URL,
    riskScorer,
    jobTimeoutMs: options.jobTimeoutMs,
    stages: options.stages,
    logger,
    metrics,
    now: nowFn,
  });

  const analysisWorker = new Worker(QUEUE_NAMES.PR_ANALYSIS, processAnalyzePr, {
    connection: analysisWorkerRedis,
    concurrency: config.WORKER_CONCURRENCY,
    lockDuration: options.lockDurationMs ?? WORKER_LOCK_DURATION_MS,
    stalledInterval: options.stalledIntervalMs ?? WORKER_STALLED_INTERVAL_MS,
    maxStalledCount: options.maxStalledCount ?? WORKER_MAX_STALLED_COUNT,
  });

  analysisWorker.on("error", (error: Error) => {
    logger.error({ err: error }, "Analysis worker error");
  });

  const handleFinalFailure = async (job: Job | undefined, error: Error): Promise<void> => {
    if (job === undefined) {
      logger.error({ err: error }, "Analysis worker failed without job context");
      return;
    }

    const maxAttempts = job.opts.attempts ?? config.JOB_ATTEMPTS;
    const isFinal = error instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;
    if (!isFinal) {
      logger.warn(
        {
          jobId: job.id,
          attemptsMade: job.attemptsMade,
          maxAttempts,
          err: error,
        },
        "Analysis job failed transiently; BullMQ will retry",
      );
      return;
    }

    const classification = classifyJobError(error);
    const data = job.data as { runId?: unknown } | undefined;
    const runId = typeof data?.runId === "string" ? data.runId : job.id;

    if (runId === undefined) {
      logger.error({ err: error, jobId: job.id }, "Final job failure missing runId");
      return;
    }

    const finishedAt = nowFn();
    try {
      await runs.finish(db.client, {
        runId,
        status: "failed",
        errorCode: classification.errorCode,
        errorMessage: classification.errorMessage,
        finishedAt,
      });
      metrics.analysisRunsTotal.inc({ status: "failed", skip_reason: "none" });
    } catch (dbError: unknown) {
      logger.error({ err: dbError, runId }, "Failed to mark run as failed in database");
    }

    try {
      const failedRun = await runs.findByIdWithContext(db.client, runId);
      if (failedRun !== null) {
        const parts = failedRun.pullRequest.repository.fullName.split("/");
        const owner = parts[0];
        const repo = parts[1];
        if (owner && repo) {
          const githubClient = await getInstallationClient(
            failedRun.pullRequest.repository.installationId,
          );
          await postNoticeCommentIfAllowed({
            db: db.client,
            githubClient,
            runId,
            owner,
            repo,
            pullNumber: failedRun.pullRequest.number,
            notice: {
              kind: "failed",
              headSha: failedRun.headSha,
              runId,
            },
            logger,
            now: finishedAt,
          });
        }
      }
    } catch (noticeError: unknown) {
      logger.warn({ err: noticeError, runId }, "Failed to post terminal failure notice");
    }

    try {
      await enqueueDlq(dlqQueue, {
        runId,
        jobId: job.id ?? runId,
        attemptsMade: job.attemptsMade,
        errorCode: classification.errorCode,
        errorMessage: classification.errorMessage,
        failedAt: finishedAt.toISOString(),
      });
      logger.error(
        {
          runId,
          jobId: job.id,
          attemptsMade: job.attemptsMade,
          errorCode: classification.errorCode,
        },
        "Analysis job exhausted retries; routed to DLQ",
      );
    } catch (dlqError: unknown) {
      logger.error({ err: dlqError, runId }, "Failed to enqueue job into DLQ");
    }
  };

  analysisWorker.on("failed", (job, error) => {
    void handleFinalFailure(job, error);
  });

  let maintenanceWorker: Worker | null = null;
  if (maintenanceWorkerRedis !== null) {
    const processMaintenance = createMaintenanceProcessor({
      db: db.client,
      analysisQueue,
      logger,
      now: nowFn,
    });

    maintenanceWorker = new Worker(QUEUE_NAMES.MAINTENANCE, processMaintenance, {
      connection: maintenanceWorkerRedis,
      concurrency: 1,
    });

    maintenanceWorker.on("error", (error: Error) => {
      logger.error({ err: error }, "Maintenance worker error");
    });
  }

  let healthServer: HealthServerHandle | null = null;
  if (options.enableHealthServer !== false) {
    healthServer = await startHealthServer({
      port: config.WORKER_HTTP_PORT,
      readinessChecks: {
        postgres: async () => {
          await db.client.$queryRaw`SELECT 1`;
        },
        redis: () => pingRedis(queueRedis),
      },
      metrics,
      metricsToken: config.METRICS_TOKEN,
      onMetricsScrape: () => refreshQueueDepthMetrics(analysisQueue, dlqQueue, metrics),
      logger,
    });
  }

  let shutdownPromise: Promise<void> | undefined;

  const shutdown = (timeoutMs: number = DEFAULT_SHUTDOWN_TIMEOUT_MS): Promise<void> => {
    if (shutdownPromise !== undefined) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      logger.info("Draining worker queues for shutdown");
      const closeWorkers = Promise.all([
        analysisWorker.close(),
        maintenanceWorker !== null ? maintenanceWorker.close() : Promise.resolve(),
      ]);

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closeWorkers,
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              logger.warn({ timeoutMs }, "Worker drain timed out; forcing connection close");
              resolve();
            }, timeoutMs);
            timer.unref();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }

      if (healthServer !== null) {
        await healthServer.close().catch((error: unknown) => {
          logger.warn({ err: error }, "Error closing worker health server");
        });
      }

      await Promise.all([
        analysisQueue.close().catch(() => undefined),
        dlqQueue.close().catch(() => undefined),
        maintenanceQueue !== null
          ? maintenanceQueue.close().catch(() => undefined)
          : Promise.resolve(),
      ]);

      await Promise.all([
        closeRedisConnection(queueRedis),
        closeRedisConnection(analysisWorkerRedis),
        maintenanceWorkerRedis !== null
          ? closeRedisConnection(maintenanceWorkerRedis)
          : Promise.resolve(),
        db.disconnect().catch((error: unknown) => {
          logger.warn({ err: error }, "Error disconnecting database client");
        }),
      ]);
    })();

    return shutdownPromise;
  };

  return {
    analysisWorker,
    maintenanceWorker,
    analysisQueue,
    dlqQueue,
    maintenanceQueue,
    healthServer,
    metrics,
    shutdown,
  };
}
