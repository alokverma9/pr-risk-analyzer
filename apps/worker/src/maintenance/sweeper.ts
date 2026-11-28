import { runs, type DbClient } from "@pra/db";
import { enqueueAnalysis, type PrAnalysisQueue } from "@pra/queue";
import { type Logger, SWEEPER_ORPHAN_AGE_MS } from "@pra/shared";

export interface RunSweeperOptions {
  orphanAgeMs?: number | undefined;
  batchLimit?: number | undefined;
  now?: (() => Date) | undefined;
}

export interface SweeperResult {
  scanned: number;
  reEnqueued: number;
}

/**
 * Finds `queued` runs older than `orphanAgeMs` (default 2 minutes) and idempotently
 * re-enqueues them into BullMQ (`jobId = runId`), updating `enqueued_at`.
 */
export async function runSweeper(
  db: DbClient,
  queue: PrAnalysisQueue,
  logger: Logger,
  options?: RunSweeperOptions,
): Promise<SweeperResult> {
  const now = options?.now?.() ?? new Date();
  const orphanAgeMs = options?.orphanAgeMs ?? SWEEPER_ORPHAN_AGE_MS;
  const olderThan = new Date(now.getTime() - orphanAgeMs);

  const orphaned = await runs.listOrphanedQueued(db, {
    olderThan,
    limit: options?.batchLimit ?? 100,
  });

  let reEnqueued = 0;
  for (const run of orphaned) {
    try {
      await enqueueAnalysis(queue, run.id);
      await runs.markEnqueued(db, run.id, now);
      reEnqueued += 1;
      logger.info({ runId: run.id }, "Sweeper re-enqueued orphaned analysis run");
    } catch (error: unknown) {
      logger.error({ err: error, runId: run.id }, "Sweeper failed to re-enqueue run");
    }
  }

  return {
    scanned: orphaned.length,
    reEnqueued,
  };
}
