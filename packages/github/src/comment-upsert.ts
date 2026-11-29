import { NotFoundError } from "@pra/shared";
import type { GithubInstallationClient, GithubIssueComment } from "./installation-client.js";

export interface UpsertPullRequestCommentInput {
  client: GithubInstallationClient;
  owner: string;
  repo: string;
  pullNumber: number;
  marker: string;
  body: string;
  existingCommentId?: number | null | undefined;
  botLogin?: string | undefined;
}

export type UpsertCommentAction = "created" | "updated" | "unchanged";

export interface UpsertPullRequestCommentResult {
  commentId: number;
  action: UpsertCommentAction;
}

function isBotMarkerComment(
  comment: GithubIssueComment,
  marker: string,
  botLogin?: string,
): boolean {
  if (comment.userType !== "Bot") {
    return false;
  }
  if (botLogin !== undefined && comment.userLogin !== botLogin) {
    return false;
  }
  return comment.body.includes(marker);
}

/**
 * Upserts a single living PR comment identified by a hidden marker and Bot author.
 *
 * - Fast path: if `existingCommentId` is known, updates it directly (falling back to
 *   marker lookup if the comment was deleted on GitHub).
 * - Discovery path: lists paginated issue comments, finds the existing Bot comment
 *   with `marker`, skips the API write if the body is identical, updates if changed,
 *   or creates a new comment if none exists.
 */
export async function upsertPullRequestComment(
  input: UpsertPullRequestCommentInput,
): Promise<UpsertPullRequestCommentResult> {
  const { client, owner, repo, pullNumber, marker, body, existingCommentId, botLogin } = input;

  if (existingCommentId !== undefined && existingCommentId !== null) {
    try {
      const updated = await client.updateIssueComment({
        owner,
        repo,
        commentId: existingCommentId,
        body,
      });
      return {
        commentId: updated.id,
        action: "updated",
      };
    } catch (error: unknown) {
      if (!(error instanceof NotFoundError)) {
        throw error;
      }
      // Comment was deleted externally; fall through to marker lookup / create.
    }
  }

  const comments = await client.listIssueComments({ owner, repo, pullNumber });
  const existing = comments.find((comment) => isBotMarkerComment(comment, marker, botLogin));

  if (existing !== undefined) {
    if (existing.body === body) {
      return {
        commentId: existing.id,
        action: "unchanged",
      };
    }

    const updated = await client.updateIssueComment({
      owner,
      repo,
      commentId: existing.id,
      body,
    });
    return {
      commentId: updated.id,
      action: "updated",
    };
  }

  const created = await client.createIssueComment({
    owner,
    repo,
    pullNumber,
    body,
  });
  return {
    commentId: created.id,
    action: "created",
  };
}
