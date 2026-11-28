import { type ConnectionOptions, type JobsOptions, Queue } from "bullmq";
import {
  DEFAULT_JOB_ATTEMPTS,
  ERROR_CODES,
  QUEUE_DEFAULT_BACKOFF_DELAY_MS,
  QUEUE_DEFAULT_BACKOFF_JITTER,
  QUEUE_NAMES,
  QUEUE_REMOVE_ON_COMPLETE_AGE_SECONDS,
  QUEUE_REMOVE_ON_COMPLETE_COUNT,
  QUEUE_REMOVE_ON_FAIL_COUNT,
  REDIS_PRODUCER_COMMAND_TIMEOUT_MS,
  RETENTION_INTERVAL_MS,
  SWEEPER_INTERVAL_MS,
  UpstreamError,
} from "@pra/shared";
import {
  parsePrAnalysisDlq,
  parsePrAnalysisJob,
  type PrAnalysisDlqPayload,
  type PrAnalysisJobPayload,
} from "./schemas.js";

export const PR_ANALYSIS_JOB_NAME = "analyze-pr";
export const PR_ANALYSIS_DLQ_JOB_NAME = "failed-analysis";
export const MAINTENANCE_JOB_NAMES = {
  SWEEPER: "sweeper",
  RETENTION: "retention",
} as const;

export type MaintenanceJobName = (typeof MAINTENANCE_JOB_NAMES)[keyof typeof MAINTENANCE_JOB_NAMES];

export type PrAnalysisQueue = Queue<PrAnalysisJobPayload, void, typeof PR_ANALYSIS_JOB_NAME>;
export type PrAnalysisDlqQueue = Queue<PrAnalysisDlqPayload, void, typeof PR_ANALYSIS_DLQ_JOB_NAME>;
export type MaintenanceQueue = Queue<Record<string, never>, void, MaintenanceJobName>;

export interface CreatePrAnalysisQueueOptions {
  attempts?: number | undefined;
}

export interface EnqueueAnalysisOptions {
  timeoutMs?: number | undefined;
}

export interface RegisterMaintenanceSchedulesOptions {
  sweeperIntervalMs?: number | undefined;
  retentionIntervalMs?: number | undefined;
}

/**
 * Builds default BullMQ job options for PR analysis jobs.
 */
export function buildPrAnalysisDefaultJobOptions(
  attempts: number = DEFAULT_JOB_ATTEMPTS,
): JobsOptions {
  return {
    attempts,
    backoff: {
      type: "exponential",
      delay: QUEUE_DEFAULT_BACKOFF_DELAY_MS,
      jitter: QUEUE_DEFAULT_BACKOFF_JITTER,
    },
    removeOnComplete: {
      count: QUEUE_REMOVE_ON_COMPLETE_COUNT,
      age: QUEUE_REMOVE_ON_COMPLETE_AGE_SECONDS,
    },
    removeOnFail: {
      count: QUEUE_REMOVE_ON_FAIL_COUNT,
    },
  };
}

/**
 * Creates the BullMQ `pr-analysis` queue with bounded retention and retry defaults.
 */
export function createPrAnalysisQueue(
  connection: ConnectionOptions,
  options?: CreatePrAnalysisQueueOptions,
): PrAnalysisQueue {
  return new Queue<PrAnalysisJobPayload, void, typeof PR_ANALYSIS_JOB_NAME>(
    QUEUE_NAMES.PR_ANALYSIS,
    {
      connection,
      defaultJobOptions: buildPrAnalysisDefaultJobOptions(options?.attempts),
    },
  );
}

/**
 * Enqueues a PR analysis job idempotently using `jobId = runId`.
 * Validates the payload with zod before calling BullMQ, bounds queue latency with a timeout,
 * and maps queue errors to `UpstreamError` (503).
 */
export async function enqueueAnalysis(
  queue: PrAnalysisQueue,
  runId: string,
  options?: EnqueueAnalysisOptions,
): Promise<string> {
  const payload = parsePrAnalysisJob({ runId });
  const timeoutMs = options?.timeoutMs ?? REDIS_PRODUCER_COMMAND_TIMEOUT_MS;

  const addPromise = queue.add(PR_ANALYSIS_JOB_NAME, payload, {
    jobId: payload.runId,
  });
  // Prevent unhandled rejection if the timeout wins while BullMQ is still connecting.
  void addPromise.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const job = await Promise.race([
      addPromise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Queue enqueue timed out after ${String(timeoutMs)}ms`));
        }, timeoutMs);
        timer.unref();
      }),
    ]);
    return job.id ?? payload.runId;
  } catch (error: unknown) {
    throw new UpstreamError("Failed to enqueue PR analysis job", {
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      title: "Queue service unavailable",
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Creates the BullMQ `pr-analysis-dlq` dead-letter queue.
 */
export function createPrAnalysisDlqQueue(connection: ConnectionOptions): PrAnalysisDlqQueue {
  return new Queue<PrAnalysisDlqPayload, void, typeof PR_ANALYSIS_DLQ_JOB_NAME>(
    QUEUE_NAMES.PR_ANALYSIS_DLQ,
    {
      connection,
    },
  );
}

/**
 * Pushes a terminally failed job record onto the `pr-analysis-dlq` queue.
 */
export async function enqueueDlq(
  queue: PrAnalysisDlqQueue,
  payload: PrAnalysisDlqPayload,
): Promise<string> {
  const validated = parsePrAnalysisDlq(payload);
  const job = await queue.add(PR_ANALYSIS_DLQ_JOB_NAME, validated, {
    jobId: `dlq-${validated.runId}-${String(validated.attemptsMade)}`,
  });
  return job.id ?? validated.runId;
}

/**
 * Creates the BullMQ `maintenance` queue for sweeper and retention jobs.
 */
export function createMaintenanceQueue(connection: ConnectionOptions): MaintenanceQueue {
  return new Queue<Record<string, never>, void, MaintenanceJobName>(QUEUE_NAMES.MAINTENANCE, {
    connection,
    defaultJobOptions: {
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 200 },
    },
  });
}

/**
 * Registers repeatable job schedulers for the orphaned-run sweeper and payload retention jobs.
 */
export async function registerMaintenanceSchedules(
  queue: MaintenanceQueue,
  options?: RegisterMaintenanceSchedulesOptions,
): Promise<void> {
  await queue.upsertJobScheduler(
    MAINTENANCE_JOB_NAMES.SWEEPER,
    { every: options?.sweeperIntervalMs ?? SWEEPER_INTERVAL_MS },
    { name: MAINTENANCE_JOB_NAMES.SWEEPER, data: {} },
  );

  await queue.upsertJobScheduler(
    MAINTENANCE_JOB_NAMES.RETENTION,
    { every: options?.retentionIntervalMs ?? RETENTION_INTERVAL_MS },
    { name: MAINTENANCE_JOB_NAMES.RETENTION, data: {} },
  );
}
