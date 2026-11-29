import type { DbClient } from "../client.js";
import {
  type AnalysisRun,
  Prisma,
  type PullRequest,
  type Repository,
  type RunStatus,
  type SkipReason,
} from "../generated/prisma/client.js";

export type RunWithContext = AnalysisRun & {
  pullRequest: PullRequest & {
    repository: Repository;
  };
};

export interface CreateRunInput {
  pullRequestId: string;
  repositoryId: bigint;
  headSha: string;
  baseSha: string;
  triggerDeliveryId?: string | null | undefined;
  analyzerVersion: string;
}

export interface SupersedeOlderRunsInput {
  pullRequestId: string;
  excludeHeadSha?: string | undefined;
  statuses?: readonly RunStatus[] | undefined;
  finishedAt?: Date | undefined;
}

export type TerminalRunStatus = "succeeded" | "failed" | "skipped" | "superseded";

export interface FinishRunInput {
  runId: string;
  status: TerminalRunStatus;
  skipReason?: SkipReason | null | undefined;
  errorCode?: string | null | undefined;
  errorMessage?: string | null | undefined;
  finishedAt?: Date | undefined;
  queueWaitMs?: number | null | undefined;
  durationMs?: number | null | undefined;
  stageTimings?: Prisma.InputJsonValue | null | undefined;
  signals?: Prisma.InputJsonValue | null | undefined;
  commentId?: bigint | null | undefined;
}

export interface ListOrphanedQueuedInput {
  olderThan: Date;
  limit?: number | undefined;
}

function toNullableJson(
  value: Prisma.InputJsonValue | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value === null ? Prisma.DbNull : value;
}

/**
 * Inserts an analysis run if absent for `(pull_request_id, head_sha)`.
 * Returns `{ created: false, run }` with the existing row when a duplicate arrives.
 */
export async function createIfAbsent(
  db: DbClient,
  input: CreateRunInput,
): Promise<{ created: boolean; run: AnalysisRun }> {
  const inserted = await db.analysisRun.createManyAndReturn({
    data: [
      {
        pullRequestId: input.pullRequestId,
        repositoryId: input.repositoryId,
        headSha: input.headSha,
        baseSha: input.baseSha,
        triggerDeliveryId: input.triggerDeliveryId ?? null,
        analyzerVersion: input.analyzerVersion,
      },
    ],
    skipDuplicates: true,
  });

  const createdRun = inserted[0];
  if (createdRun !== undefined) {
    return { created: true, run: createdRun };
  }

  const existing = await db.analysisRun.findUniqueOrThrow({
    where: {
      pullRequestId_headSha: {
        pullRequestId: input.pullRequestId,
        headSha: input.headSha,
      },
    },
  });

  return { created: false, run: existing };
}

/**
 * Atomically transitions a run from `queued` to `running` via compare-and-set.
 * Returns the claimed run, or `null` if another worker claimed it or it is no longer queued.
 */
export async function claim(
  db: DbClient,
  runId: string,
  now: Date = new Date(),
): Promise<AnalysisRun | null> {
  const claimed = await db.analysisRun.updateManyAndReturn({
    where: {
      id: runId,
      status: "queued",
    },
    data: {
      status: "running",
      startedAt: now,
      attempt: { increment: 1 },
    },
  });

  return claimed[0] ?? null;
}

/**
 * Re-claims an already `running` run after a BullMQ retry or stalled-job recovery,
 * using compare-and-set on `(id, status = 'running', attempt = expectedAttempt)`.
 */
export async function reclaimRunning(
  db: DbClient,
  runId: string,
  expectedAttempt: number,
): Promise<AnalysisRun | null> {
  const claimed = await db.analysisRun.updateManyAndReturn({
    where: {
      id: runId,
      status: "running",
      attempt: expectedAttempt,
    },
    data: {
      attempt: { increment: 1 },
    },
  });

  return claimed[0] ?? null;
}

/**
 * Loads an analysis run with its pull request and repository context.
 */
export async function findByIdWithContext(
  db: DbClient,
  runId: string,
): Promise<RunWithContext | null> {
  return db.analysisRun.findUnique({
    where: { id: runId },
    include: {
      pullRequest: {
        include: {
          repository: true,
        },
      },
    },
  });
}

/**
 * Marks older in-flight (`queued` or `running` by default) runs for a PR as `superseded`.
 * Returns the number of superseded runs.
 */
export async function supersedeOlder(
  db: DbClient,
  input: SupersedeOlderRunsInput,
): Promise<number> {
  const statuses = input.statuses ?? (["queued", "running"] as const);
  if (statuses.length === 0) {
    return 0;
  }

  const result = await db.analysisRun.updateMany({
    where: {
      pullRequestId: input.pullRequestId,
      status: { in: [...statuses] },
      ...(input.excludeHeadSha !== undefined ? { headSha: { not: input.excludeHeadSha } } : {}),
    },
    data: {
      status: "superseded",
      finishedAt: input.finishedAt ?? new Date(),
    },
  });

  return result.count;
}

/**
 * Marks a run with a terminal status and optional timings, signals, error details, or comment ID.
 */
export async function finish(db: DbClient, input: FinishRunInput): Promise<AnalysisRun | null> {
  const stageTimings = toNullableJson(input.stageTimings);
  const signals = toNullableJson(input.signals);

  const updated = await db.analysisRun.updateManyAndReturn({
    where: { id: input.runId },
    data: {
      status: input.status,
      finishedAt: input.finishedAt ?? new Date(),
      ...(input.skipReason !== undefined ? { skipReason: input.skipReason } : {}),
      ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
      ...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}),
      ...(input.queueWaitMs !== undefined ? { queueWaitMs: input.queueWaitMs } : {}),
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      ...(stageTimings !== undefined ? { stageTimings } : {}),
      ...(signals !== undefined ? { signals } : {}),
      ...(input.commentId !== undefined ? { commentId: input.commentId } : {}),
    },
  });

  return updated[0] ?? null;
}

/**
 * Records the timestamp when a queued run was successfully handed off to BullMQ.
 */
export async function markEnqueued(
  db: DbClient,
  runId: string,
  enqueuedAt: Date = new Date(),
): Promise<AnalysisRun | null> {
  const updated = await db.analysisRun.updateManyAndReturn({
    where: { id: runId },
    data: { enqueuedAt },
  });

  return updated[0] ?? null;
}

/**
 * Lists `queued` runs created before `olderThan` for sweeper recovery.
 */
export async function listOrphanedQueued(
  db: DbClient,
  input: ListOrphanedQueuedInput,
): Promise<AnalysisRun[]> {
  return db.analysisRun.findMany({
    where: {
      status: "queued",
      queuedAt: { lt: input.olderThan },
    },
    orderBy: { queuedAt: "asc" },
    take: input.limit ?? 100,
  });
}

/**
 * Returns the most recent persisted GitHub `comment_id` for a pull request, if any.
 */
export async function findLatestCommentIdForPullRequest(
  db: DbClient,
  pullRequestId: string,
): Promise<bigint | null> {
  const row = await db.analysisRun.findFirst({
    where: {
      pullRequestId,
      commentId: { not: null },
    },
    orderBy: { finishedAt: "desc" },
    select: { commentId: true },
  });

  return row?.commentId ?? null;
}

/**
 * Persists the GitHub `comment_id` on an analysis run immediately after upsert.
 */
export async function setCommentId(
  db: DbClient,
  runId: string,
  commentId: bigint,
): Promise<AnalysisRun | null> {
  const updated = await db.analysisRun.updateManyAndReturn({
    where: { id: runId },
    data: { commentId },
  });

  return updated[0] ?? null;
}

/**
 * Checks whether a `budget_exceeded` notice comment was already posted for this
 * repository during the current UTC day (`[dayStart, dayEnd)`).
 */
export async function hasBudgetNoticeBeenPostedToday(
  db: DbClient,
  repositoryId: bigint,
  now: Date = new Date(),
): Promise<boolean> {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);

  const existing = await db.analysisRun.findFirst({
    where: {
      repositoryId,
      status: "skipped",
      skipReason: "budget_exceeded",
      commentId: { not: null },
      finishedAt: {
        gte: dayStart,
        lt: dayEnd,
      },
    },
    select: { id: true },
  });

  return existing !== null;
}
