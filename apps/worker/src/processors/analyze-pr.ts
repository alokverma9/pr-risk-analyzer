import fs from "node:fs/promises";
import { runs, type DbClient } from "@pra/db";
import { DiffTooLargeError, type GithubInstallationClient } from "@pra/github";
import type { RiskScorer } from "@pra/llm";
import { parsePrAnalysisJob } from "@pra/queue";
import {
  createChildLogger,
  ERROR_CODES,
  type Logger,
  type MetricsRegistry,
  runWithLogContext,
  ValidationError,
  WORKER_JOB_TIMEOUT_MS,
} from "@pra/shared";
import type { Job } from "bullmq";
import { CodedUnrecoverableError, toBullMqJobError } from "../errors.js";
import { fetchDiffStage } from "../pipeline/fetch-diff.js";
import { fetchRepoStage } from "../pipeline/fetch-repo.js";
import { impactStage } from "../pipeline/impact.js";
import { BudgetExceededError, llmStage } from "../pipeline/llm.js";
import { parseGraphStage } from "../pipeline/parse-graph.js";
import {
  buildDocsUrl,
  postCommentStage,
  postNoticeCommentIfAllowed,
} from "../pipeline/post-comment.js";
import { runPipeline } from "../pipeline/runner.js";
import { signalsStage } from "../pipeline/signals.js";
import type { PipelineContext, PipelineStage } from "../pipeline/types.js";

class RunSupersededError extends Error {
  constructor(runId: string) {
    super(`Run ${runId} was superseded`);
    this.name = "RunSupersededError";
  }
}

export interface AnalyzePrProcessorDeps {
  db: DbClient;
  getInstallationClient: (installationId: bigint) => Promise<GithubInstallationClient>;
  maxDiffBytes: number;
  maxTarballMb?: number | undefined;
  maxGraphFiles?: number | undefined;
  impactMaxDepth?: number | undefined;
  impactMaxNodes?: number | undefined;
  llmMaxInputTokens?: number | undefined;
  repoDailyTokenBudget?: number | undefined;
  publicBaseUrl?: string | undefined;
  riskScorer?: RiskScorer | undefined;
  jobTimeoutMs?: number | undefined;
  stages?: readonly PipelineStage[] | undefined;
  logger: Logger;
  metrics?: MetricsRegistry | undefined;
  now?: (() => Date) | undefined;
}

function splitRepoFullName(fullName: string): { owner: string; repo: string } {
  const parts = fullName.split("/");
  const owner = parts[0];
  const repo = parts[1];
  if (parts.length !== 2 || !owner || !repo) {
    throw new ValidationError(`Invalid repository full_name: ${fullName}`);
  }
  return { owner, repo };
}

function computeQueueWaitMs(queuedAt: Date, startedAt: Date): number {
  return Math.max(0, startedAt.getTime() - queuedAt.getTime());
}

function computeDurationMs(startedAt: Date, finishedAt: Date): number {
  return Math.max(0, finishedAt.getTime() - startedAt.getTime());
}

/**
 * Creates the BullMQ processor for `pr-analysis` jobs.
 * Enforces payload validation, CAS run claiming (including stalled-job reclaim),
 * stale-head supersede checks, staged execution with timings, and terminal finalization.
 */
export function createAnalyzePrProcessor(deps: AnalyzePrProcessorDeps) {
  const nowFn = deps.now ?? (() => new Date());
  const jobTimeoutMs = deps.jobTimeoutMs ?? WORKER_JOB_TIMEOUT_MS;
  const stages = deps.stages ?? [
    fetchDiffStage,
    fetchRepoStage,
    parseGraphStage,
    impactStage,
    signalsStage,
    llmStage,
    postCommentStage,
  ];

  return async function processAnalyzePrJob(job: Job): Promise<void> {
    let runId: string;
    try {
      const payload = parsePrAnalysisJob(job.data);
      runId = payload.runId;
    } catch (error: unknown) {
      throw new CodedUnrecoverableError(
        error instanceof Error ? error.message : "Invalid job payload",
        ERROR_CODES.INVALID_PAYLOAD,
        error,
      );
    }

    const log = deps.logger.child({ runId, jobId: job.id });
    const runContext = await runs.findByIdWithContext(deps.db, runId);
    if (runContext === null) {
      log.warn("Analysis run not found; acknowledging job");
      return;
    }

    const claimTime = nowFn();
    let activeRun = await runs.claim(deps.db, runId, claimTime);

    if (activeRun === null) {
      if (runContext.status === "running") {
        const isRetryOrStalled =
          job.attemptsMade > 0 || job.attemptsStarted > 1 || job.stalledCounter > 0;
        if (!isRetryOrStalled) {
          log.info("Run already claimed by another worker; acknowledging duplicate job");
          return;
        }

        activeRun = await runs.reclaimRunning(deps.db, runId, runContext.attempt);
        if (activeRun === null) {
          log.info("Run reclaim lost race; acknowledging job");
          return;
        }
      } else {
        log.info(
          { status: runContext.status },
          "Run is not queued; acknowledging job without processing",
        );
        return;
      }
    }

    const startedAt = activeRun.startedAt ?? claimTime;
    const queueWaitMs = computeQueueWaitMs(runContext.queuedAt, startedAt);
    deps.metrics?.queueWaitSeconds.observe(queueWaitMs / 1000);

    if (runContext.headSha !== runContext.pullRequest.latestHeadSha) {
      const finishedAt = nowFn();
      await runs.finish(deps.db, {
        runId,
        status: "superseded",
        finishedAt,
        queueWaitMs,
        durationMs: computeDurationMs(startedAt, finishedAt),
      });
      deps.metrics?.analysisRunsTotal.inc({ status: "superseded", skip_reason: "none" });
      log.info(
        {
          deliveryId: runContext.triggerDeliveryId ?? undefined,
          repo: runContext.pullRequest.repository.fullName,
          prNumber: runContext.pullRequest.number,
          runHeadSha: runContext.headSha,
          latestHeadSha: runContext.pullRequest.latestHeadSha,
        },
        "Run head SHA is stale; marked superseded",
      );
      return;
    }

    const { owner, repo } = splitRepoFullName(runContext.pullRequest.repository.fullName);
    const repoLog = createChildLogger(log, {
      deliveryId: runContext.triggerDeliveryId ?? undefined,
      repo: runContext.pullRequest.repository.fullName,
      prNumber: runContext.pullRequest.number,
    });

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => {
      controller.abort(new Error(`Job exceeded timeout of ${String(jobTimeoutMs)}ms`));
    }, jobTimeoutMs);
    timeoutHandle.unref();

    let ctx: PipelineContext | undefined;
    try {
      const githubClient = await deps.getInstallationClient(
        runContext.pullRequest.repository.installationId,
      );

      const pipelineCtx: PipelineContext = {
        runId,
        repositoryId: runContext.repositoryId,
        installationId: runContext.pullRequest.repository.installationId,
        owner,
        repo,
        pullNumber: runContext.pullRequest.number,
        baseSha: runContext.baseSha,
        headSha: runContext.headSha,
        pullRequestTitle: runContext.pullRequest.title,
        pullRequestAuthor: runContext.pullRequest.authorLogin,
        baseRef: runContext.pullRequest.baseRef,
        headRef: runContext.pullRequest.headRef,
        maxDiffBytes: deps.maxDiffBytes,
        maxTarballMb: deps.maxTarballMb,
        maxGraphFiles: deps.maxGraphFiles,
        impactMaxDepth: deps.impactMaxDepth,
        impactMaxNodes: deps.impactMaxNodes,
        llmMaxInputTokens: deps.llmMaxInputTokens,
        dailyTokenBudget:
          runContext.pullRequest.repository.dailyTokenBudget ?? deps.repoDailyTokenBudget,
        publicBaseUrl: deps.publicBaseUrl,
        startedAt,
        db: deps.db,
        githubClient,
        riskScorer: deps.riskScorer,
        now: nowFn,
        logger: repoLog,
        metrics: deps.metrics,
        signal: controller.signal,
        diffOnlyMode: false,
        skippedStages: [],
      };
      ctx = pipelineCtx;

      const result = await runWithLogContext(
        {
          deliveryId: runContext.triggerDeliveryId ?? undefined,
          runId,
          repo: runContext.pullRequest.repository.fullName,
          prNumber: runContext.pullRequest.number,
        },
        () =>
          runPipeline(stages, pipelineCtx, {
            beforeStage: async () => {
              const latest = await runs.findByIdWithContext(deps.db, runId);
              if (
                latest === null ||
                latest.status === "superseded" ||
                latest.headSha !== latest.pullRequest.latestHeadSha
              ) {
                throw new RunSupersededError(runId);
              }
            },
          }),
      );

      const finishedAt = nowFn();
      await runs.finish(deps.db, {
        runId,
        status: "succeeded",
        finishedAt,
        queueWaitMs,
        durationMs: computeDurationMs(startedAt, finishedAt),
        stageTimings: result.stageTimings,
        signals: ctx.signals ?? {
          diffOnlyMode: ctx.diffOnlyMode,
          ...(ctx.diffOnlyReason !== undefined ? { diffOnlyReason: ctx.diffOnlyReason } : {}),
          impactTruncated: ctx.impactResult?.truncated ?? false,
        },
        ...(ctx.commentId !== undefined ? { commentId: ctx.commentId } : {}),
      });
      deps.metrics?.analysisRunsTotal.inc({ status: "succeeded", skip_reason: "none" });

      repoLog.info(
        {
          queueWaitMs,
          durationMs: computeDurationMs(startedAt, finishedAt),
          stageTimings: result.stageTimings,
          skippedStages: result.skippedStages,
          diffOnlyMode: ctx.diffOnlyMode,
        },
        "Analysis run succeeded",
      );
    } catch (error: unknown) {
      if (error instanceof RunSupersededError) {
        const finishedAt = nowFn();
        await runs.finish(deps.db, {
          runId,
          status: "superseded",
          finishedAt,
          queueWaitMs,
          durationMs: computeDurationMs(startedAt, finishedAt),
        });
        deps.metrics?.analysisRunsTotal.inc({ status: "superseded", skip_reason: "none" });
        repoLog.info("Analysis run superseded mid-pipeline");
        return;
      }

      if (error instanceof DiffTooLargeError) {
        const finishedAt = nowFn();
        const commentId =
          ctx !== undefined
            ? await postNoticeCommentIfAllowed({
                db: deps.db,
                githubClient: ctx.githubClient,
                runId,
                owner,
                repo,
                pullNumber: runContext.pullRequest.number,
                notice: {
                  kind: "diff_too_large",
                  headSha: runContext.headSha,
                  limitDescription: `${String(Math.round(deps.maxDiffBytes / 1024))} KB`,
                  docsUrl: buildDocsUrl(deps.publicBaseUrl),
                },
                logger: repoLog,
                now: finishedAt,
              })
            : null;
        await runs.finish(deps.db, {
          runId,
          status: "skipped",
          skipReason: "diff_too_large",
          finishedAt,
          queueWaitMs,
          durationMs: computeDurationMs(startedAt, finishedAt),
          ...(commentId !== null ? { commentId } : {}),
        });
        deps.metrics?.analysisRunsTotal.inc({ status: "skipped", skip_reason: "diff_too_large" });
        repoLog.info("Analysis run skipped due to diff_too_large");
        return;
      }

      if (error instanceof BudgetExceededError) {
        const finishedAt = nowFn();
        const commentId =
          ctx !== undefined
            ? await postNoticeCommentIfAllowed({
                db: deps.db,
                githubClient: ctx.githubClient,
                runId,
                owner,
                repo,
                pullNumber: runContext.pullRequest.number,
                notice: {
                  kind: "budget_exceeded",
                  headSha: runContext.headSha,
                  resetTimeUtc: "00:00",
                },
                logger: repoLog,
                now: finishedAt,
              })
            : null;
        await runs.finish(deps.db, {
          runId,
          status: "skipped",
          skipReason: "budget_exceeded",
          finishedAt,
          queueWaitMs,
          durationMs: computeDurationMs(startedAt, finishedAt),
          ...(commentId !== null ? { commentId } : {}),
        });
        deps.metrics?.analysisRunsTotal.inc({ status: "skipped", skip_reason: "budget_exceeded" });
        repoLog.info("Analysis run skipped due to budget_exceeded");
        return;
      }

      throw toBullMqJobError(error);
    } finally {
      clearTimeout(timeoutHandle);
      if (ctx?.repoTempDir !== undefined) {
        await fs.rm(ctx.repoTempDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  };
}
