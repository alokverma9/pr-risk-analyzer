import type { DbClient } from "../client.js";
import type { PullRequest } from "../generated/prisma/client.js";

export interface UpsertPullRequestInput {
  repositoryId: bigint;
  number: number;
  title: string;
  authorLogin: string;
  baseRef: string;
  headRef: string;
  latestHeadSha: string;
  state: string;
  isDraft: boolean;
}

/**
 * Creates or updates a pull request keyed by `(repository_id, number)`.
 */
export async function upsert(db: DbClient, input: UpsertPullRequestInput): Promise<PullRequest> {
  return db.pullRequest.upsert({
    where: {
      repositoryId_number: {
        repositoryId: input.repositoryId,
        number: input.number,
      },
    },
    create: {
      repositoryId: input.repositoryId,
      number: input.number,
      title: input.title,
      authorLogin: input.authorLogin,
      baseRef: input.baseRef,
      headRef: input.headRef,
      latestHeadSha: input.latestHeadSha,
      state: input.state,
      isDraft: input.isDraft,
    },
    update: {
      title: input.title,
      authorLogin: input.authorLogin,
      baseRef: input.baseRef,
      headRef: input.headRef,
      latestHeadSha: input.latestHeadSha,
      state: input.state,
      isDraft: input.isDraft,
    },
  });
}
