import { runs, type DbClient } from "@pra/db";
import { upsertPullRequestComment, type GithubInstallationClient } from "@pra/github";
import type { Logger } from "@pra/shared";
import {
  renderNoticeComment,
  renderSuccessComment,
  type RenderNoticeInput,
} from "./comment-renderer.js";
import { PR_COMMENT_MARKER } from "./comment-sanitizer.js";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

const DEFAULT_PUBLIC_BASE_URL = "http://localhost:3000";

function normalizeBaseUrl(rawUrl: string | undefined): string {
  const base = rawUrl?.trim() || DEFAULT_PUBLIC_BASE_URL;
  return base.endsWith("/") ? base.slice(0, -1) : base;
}

export function buildDashboardRunUrl(
  publicBaseUrl: string | undefined,
  repositoryId: bigint,
  runId: string,
): string {
  return `${normalizeBaseUrl(publicBaseUrl)}/repos/${String(repositoryId)}/runs/${runId}`;
}

export function buildDocsUrl(publicBaseUrl: string | undefined): string {
  return `${normalizeBaseUrl(publicBaseUrl)}/docs`;
}

/**
 * Pipeline stage `post_comment`: renders, sanitizes, and upserts the single living PR comment.
 * Enforces guards against closed PRs and superseded runs, and persists `comment_id` immediately.
 */
export const postCommentStage: PipelineStage = {
  name: "post_comment",

  async run(ctx: PipelineContext): Promise<StageOutcome> {
    if (ctx.riskAssessment === undefined || ctx.isPullRequestClosed === true) {
      return "skipped";
    }

    let existingCommentId: bigint | null = null;
    if (ctx.db !== undefined) {
      const latest = await runs.findByIdWithContext(ctx.db, ctx.runId);
      if (
        latest === null ||
        latest.status === "superseded" ||
        latest.headSha !== latest.pullRequest.latestHeadSha ||
        latest.pullRequest.state === "closed"
      ) {
        ctx.logger.info(
          {
            runId: ctx.runId,
            status: latest?.status,
            prState: latest?.pullRequest.state,
          },
          "Skipping PR comment post because run is superseded or PR is closed",
        );
        return "skipped";
      }

      existingCommentId = await runs.findLatestCommentIdForPullRequest(
        ctx.db,
        latest.pullRequestId,
      );
    }

    const nowFn = ctx.now ?? (() => new Date());
    const durationMs =
      ctx.startedAt !== undefined ? Math.max(0, nowFn().getTime() - ctx.startedAt.getTime()) : 0;

    const body = renderSuccessComment({
      assessment: ctx.riskAssessment,
      impactResult: ctx.impactResult,
      coverageGaps: ctx.signals?.coverageGaps.gaps,
      evidenceTruncated: ctx.evidenceTruncated ?? false,
      headSha: ctx.headSha,
      durationMs,
      model: ctx.scoreResult?.model ?? "unknown",
      dashboardUrl: buildDashboardRunUrl(ctx.publicBaseUrl, ctx.repositoryId, ctx.runId),
    });

    const result = await upsertPullRequestComment({
      client: ctx.githubClient,
      owner: ctx.owner,
      repo: ctx.repo,
      pullNumber: ctx.pullNumber,
      marker: PR_COMMENT_MARKER,
      body,
      existingCommentId: existingCommentId !== null ? Number(existingCommentId) : null,
    });

    const commentId = BigInt(result.commentId);
    ctx.commentId = commentId;

    if (ctx.db !== undefined) {
      await runs.setCommentId(ctx.db, ctx.runId, commentId);
    }

    ctx.logger.info(
      {
        action: result.action,
        commentId: result.commentId,
      },
      "Upserted PR risk analysis comment",
    );

    return "completed";
  },
};

export interface PostNoticeCommentInput {
  db: DbClient;
  githubClient: GithubInstallationClient;
  runId: string;
  owner: string;
  repo: string;
  pullNumber: number;
  notice: RenderNoticeInput;
  logger: Logger;
  now?: Date | undefined;
}

/**
 * Posts a notice comment (`diff_too_large`, `budget_exceeded`, `failed`) if the run
 * is still current, the PR is open, and (for `budget_exceeded`) no budget notice was
 * already posted for the repository in the current UTC day.
 *
 * Best-effort: logs and returns `null` if GitHub comment upsert fails so terminal
 * run finalization and DLQ handling are never blocked.
 */
export async function postNoticeCommentIfAllowed(
  input: PostNoticeCommentInput,
): Promise<bigint | null> {
  const { db, githubClient, runId, owner, repo, pullNumber, notice, logger } = input;
  const now = input.now ?? new Date();

  try {
    const latest = await runs.findByIdWithContext(db, runId);
    if (
      latest === null ||
      latest.status === "superseded" ||
      latest.headSha !== latest.pullRequest.latestHeadSha ||
      latest.pullRequest.state === "closed"
    ) {
      logger.info(
        { runId, kind: notice.kind, status: latest?.status, prState: latest?.pullRequest.state },
        "Skipping notice comment because run is superseded or PR is closed",
      );
      return null;
    }

    if (notice.kind === "budget_exceeded") {
      const alreadyPosted = await runs.hasBudgetNoticeBeenPostedToday(db, latest.repositoryId, now);
      if (alreadyPosted) {
        logger.info(
          { runId, repositoryId: String(latest.repositoryId) },
          "Skipping budget_exceeded notice because one was already posted today",
        );
        return null;
      }
    }

    const existingCommentId = await runs.findLatestCommentIdForPullRequest(
      db,
      latest.pullRequestId,
    );
    const body = renderNoticeComment(notice);

    const result = await upsertPullRequestComment({
      client: githubClient,
      owner,
      repo,
      pullNumber,
      marker: PR_COMMENT_MARKER,
      body,
      existingCommentId: existingCommentId !== null ? Number(existingCommentId) : null,
    });

    const commentId = BigInt(result.commentId);
    await runs.setCommentId(db, runId, commentId);

    logger.info(
      { runId, kind: notice.kind, action: result.action, commentId: result.commentId },
      "Upserted PR notice comment",
    );

    return commentId;
  } catch (error: unknown) {
    logger.warn(
      { err: error, runId, kind: notice.kind },
      "Failed to post PR notice comment; continuing with run finalization",
    );
    return null;
  }
}
