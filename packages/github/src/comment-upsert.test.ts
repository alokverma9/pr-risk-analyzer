import { NotFoundError } from "@pra/shared";
import { describe, expect, it, vi } from "vitest";
import { upsertPullRequestComment } from "./comment-upsert.js";
import type { GithubInstallationClient, GithubIssueComment } from "./installation-client.js";

const MARKER = "<!-- pr-risk-analyzer:v1 -->";

function makeComment(overrides: Partial<GithubIssueComment> = {}): GithubIssueComment {
  return {
    id: 100,
    body: `${MARKER}\nold body`,
    userLogin: "pr-risk-analyzer[bot]",
    userType: "Bot",
    createdAt: "2026-11-29T00:00:00Z",
    updatedAt: "2026-11-29T00:00:00Z",
    ...overrides,
  };
}

function createMockClient(overrides: Partial<GithubInstallationClient> = {}) {
  const listIssueComments = vi.fn<GithubInstallationClient["listIssueComments"]>(() =>
    Promise.resolve([]),
  );
  const createIssueComment = vi.fn<GithubInstallationClient["createIssueComment"]>(({ body }) =>
    Promise.resolve(makeComment({ id: 999, body })),
  );
  const updateIssueComment = vi.fn<GithubInstallationClient["updateIssueComment"]>(
    ({ commentId, body }) => Promise.resolve(makeComment({ id: commentId, body })),
  );

  const client: GithubInstallationClient = {
    getPullRequest: vi.fn(),
    compareDiff: vi.fn(),
    listPullFiles: vi.fn(),
    downloadTarballStream: vi.fn(),
    getFileContent: vi.fn(),
    listIssueComments,
    createIssueComment,
    updateIssueComment,
    ...overrides,
  };

  return {
    client,
    listIssueComments,
    createIssueComment,
    updateIssueComment,
  };
}

describe("upsertPullRequestComment", () => {
  it("uses stored commentId fast path without listing comments", async () => {
    const { client, listIssueComments, updateIssueComment } = createMockClient();
    const result = await upsertPullRequestComment({
      client,
      owner: "octo",
      repo: "repo",
      pullNumber: 12,
      marker: MARKER,
      body: `${MARKER}\nnew body`,
      existingCommentId: 100,
    });

    expect(result).toEqual({ commentId: 100, action: "updated" });
    expect(updateIssueComment).toHaveBeenCalledWith({
      owner: "octo",
      repo: "repo",
      commentId: 100,
      body: `${MARKER}\nnew body`,
    });
    expect(listIssueComments).not.toHaveBeenCalled();
  });

  it("falls back to marker lookup and creates when stored commentId returns 404", async () => {
    const updateIssueComment = vi
      .fn<GithubInstallationClient["updateIssueComment"]>()
      .mockRejectedValueOnce(new NotFoundError("Comment deleted"));
    const { client, listIssueComments, createIssueComment } = createMockClient({
      updateIssueComment,
    });

    const result = await upsertPullRequestComment({
      client,
      owner: "octo",
      repo: "repo",
      pullNumber: 12,
      marker: MARKER,
      body: `${MARKER}\nnew body`,
      existingCommentId: 100,
    });

    expect(result).toEqual({ commentId: 999, action: "created" });
    expect(listIssueComments).toHaveBeenCalledTimes(1);
    expect(createIssueComment).toHaveBeenCalledTimes(1);
  });

  it("skips API write when existing Bot comment has an identical body", async () => {
    const body = `${MARKER}\nsame body`;
    const listIssueComments = vi
      .fn<GithubInstallationClient["listIssueComments"]>()
      .mockResolvedValue([makeComment({ id: 55, body })]);
    const { client, updateIssueComment, createIssueComment } = createMockClient({
      listIssueComments,
    });

    const result = await upsertPullRequestComment({
      client,
      owner: "octo",
      repo: "repo",
      pullNumber: 12,
      marker: MARKER,
      body,
    });

    expect(result).toEqual({ commentId: 55, action: "unchanged" });
    expect(updateIssueComment).not.toHaveBeenCalled();
    expect(createIssueComment).not.toHaveBeenCalled();
  });

  it("ignores human comments containing the marker and creates a new Bot comment", async () => {
    const body = `${MARKER}\nlegit body`;
    const listIssueComments = vi
      .fn<GithubInstallationClient["listIssueComments"]>()
      .mockResolvedValue([
        makeComment({ id: 77, body: `${MARKER}\nspoof`, userLogin: "attacker", userType: "User" }),
      ]);
    const { client, updateIssueComment, createIssueComment } = createMockClient({
      listIssueComments,
    });

    const result = await upsertPullRequestComment({
      client,
      owner: "octo",
      repo: "repo",
      pullNumber: 12,
      marker: MARKER,
      body,
    });

    expect(result).toEqual({ commentId: 999, action: "created" });
    expect(updateIssueComment).not.toHaveBeenCalled();
    expect(createIssueComment).toHaveBeenCalledTimes(1);
  });

  it("is idempotent under crash-retry before DB write (re-finds by marker)", async () => {
    const firstBody = `${MARKER}\nfirst attempt`;
    const retryBody = `${MARKER}\nsecond attempt`;
    const store: GithubIssueComment[] = [];

    const { client } = createMockClient({
      listIssueComments: vi.fn<GithubInstallationClient["listIssueComments"]>(() =>
        Promise.resolve([...store]),
      ),
      createIssueComment: vi.fn<GithubInstallationClient["createIssueComment"]>(({ body }) => {
        const created = makeComment({ id: 4242, body });
        store.push(created);
        return Promise.resolve(created);
      }),
      updateIssueComment: vi.fn<GithubInstallationClient["updateIssueComment"]>(
        ({ commentId, body }) => {
          const target = store.find((c) => c.id === commentId);
          if (target === undefined) {
            return Promise.reject(new NotFoundError("Not found"));
          }
          target.body = body;
          return Promise.resolve(target);
        },
      ),
    });

    // Attempt 1: creates comment, then simulates crash before DB persists commentId
    const first = await upsertPullRequestComment({
      client,
      owner: "octo",
      repo: "repo",
      pullNumber: 12,
      marker: MARKER,
      body: firstBody,
      existingCommentId: null,
    });
    expect(first).toEqual({ commentId: 4242, action: "created" });

    // Retry: DB still has existingCommentId: null, but re-finds 4242 by marker
    const retry = await upsertPullRequestComment({
      client,
      owner: "octo",
      repo: "repo",
      pullNumber: 12,
      marker: MARKER,
      body: retryBody,
      existingCommentId: null,
    });
    expect(retry).toEqual({ commentId: 4242, action: "updated" });
    expect(store).toHaveLength(1);
  });
});
