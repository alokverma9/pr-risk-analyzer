import type { DbClient } from "@pra/db";
import { MAINTENANCE_JOB_NAMES, type PrAnalysisQueue } from "@pra/queue";
import type { Logger } from "@pra/shared";
import type { Job } from "bullmq";
import { runRetention } from "./retention.js";
import { runSweeper } from "./sweeper.js";

export interface MaintenanceProcessorDeps {
  db: DbClient;
  analysisQueue: PrAnalysisQueue;
  logger: Logger;
  now?: (() => Date) | undefined;
}

/**
 * Creates the BullMQ processor for the `maintenance` queue (`sweeper` and `retention`).
 */
export function createMaintenanceProcessor(deps: MaintenanceProcessorDeps) {
  return async function processMaintenanceJob(job: Job): Promise<void> {
    if (job.name === MAINTENANCE_JOB_NAMES.SWEEPER) {
      await runSweeper(deps.db, deps.analysisQueue, deps.logger, { now: deps.now });
      return;
    }

    if (job.name === MAINTENANCE_JOB_NAMES.RETENTION) {
      await runRetention(deps.db, deps.logger, { now: deps.now });
      return;
    }

    deps.logger.warn({ jobName: job.name, jobId: job.id }, "Unknown maintenance job name");
  };
}
