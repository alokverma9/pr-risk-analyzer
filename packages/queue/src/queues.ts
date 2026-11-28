import { type ConnectionOptions, type JobsOptions, Queue } from "bullmq";
import {
  DEFAULT_JOB_ATTEMPTS,
  ERROR_CODES,
  QUEUE_DEFAULT_BACKOFF_DELAY_MS,
  QUEUE_NAMES,
  QUEUE_REMOVE_ON_COMPLETE_AGE_SECONDS,
  QUEUE_REMOVE_ON_COMPLETE_COUNT,
  QUEUE_REMOVE_ON_FAIL_COUNT,
  REDIS_PRODUCER_COMMAND_TIMEOUT_MS,
  UpstreamError,
} from "@pra/shared";
import { parsePrAnalysisJob, type PrAnalysisJobPayload } from "./schemas.js";

export const PR_ANALYSIS_JOB_NAME = "analyze-pr";

export type PrAnalysisQueue = Queue<PrAnalysisJobPayload, void, typeof PR_ANALYSIS_JOB_NAME>;

export interface CreatePrAnalysisQueueOptions {
  attempts?: number | undefined;
}

export interface EnqueueAnalysisOptions {
  timeoutMs?: number | undefined;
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
