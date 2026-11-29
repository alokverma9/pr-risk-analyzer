import type { DbClient } from "@pra/db";
import { runs } from "@pra/db";
import type { GithubInstallationClient } from "@pra/github";
import { createLogger } from "@pra/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PR_COMMENT_MARKER } from "./comment-sanitizer.js";
import { postCommentStage, postNoticeCommentIfAllowed } from "./post-comment.js";
import type { PipelineContext } from "./types.js";

function createMockGithubClient() {
  const createIssueComment = vi.fn<GithubInstallationClient["createIssueComment"]>(() =>
    Promise.resolve({
      id: 777,
      body: "",
      userLogin: "pr-risk-analyzer[bot]",
      userType: "Bot",
      createdAt: "2026-11-29T00:00:00Z",
      updatedAt: "2026-11-29T00:00:00Z",
    }),
  );
  const updateIssueComment = vi.fn<GithubInstallationClient["updateIssueComment"]>(() =>
    Promise.resolve({
      id: 555,
      body: "",
      userLogin: "pr-risk-analyzer[bot]",
      userType: "Bot",
      createdAt: "2026-11-29T00:00:00Z",
      updatedAt: "2026-11-29T00:00:00Z",
    }),
  );

  const client: GithubInstallationClient = {
    getPullRequest: vi.fn(),
    compareDiff: vi.fn(),
    listPullFiles: vi.fn(),
    downloadTarballStream: vi.fn(),
    getFileContent: vi.fn(),
    listIssueComments: vi.fn<GithubInstallationClient["listIssueComments"]>(() =>
      Promise.resolve([]),
    ),
    createIssueComment,
    updateIssueComment,
  };

  return { client, createIssueComment, updateIssueComment };
}

function createPipelineCtx(overrides: Partial<PipelineContext> = {}): PipelineContext {
  return {
    runId: "run-1",
    repositoryId: 10n,
    installationId: 20n,
    owner: "octo",
    repo: "repo",
    pullNumber: 7,
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    maxDiffBytes: 1_048_576,
    githubClient: createMockGithubClient().client,
    logger: createLogger({ level: "silent" }),
    signal: new AbortController().signal,
    diffOnlyMode: false,
    skippedStages: [],
    startedAt: new Date("2026-11-29T10:00:00.000Z"),
    now: () => new Date("2026-11-29T10:00:02.500Z"),
    riskAssessment: {
      schemaVersion: 1,
      score: 20,
      level: "low",
      confidence: 0.9,
      summary: "Small safe change.",
      categories: {
        architectural: { score: 10, reasons: [] },
        breaking_change: { score: 0, reasons: [] },
        test_coverage: { score: 20, reasons: [] },
        security_sensitive: { score: 0, reasons: [] },
      },
      reasons: [],
      recommendations: [],
    },
    scoreResult: {
      assessment: {
        schemaVersion: 1,
        score: 20,
        level: "low",
        confidence: 0.9,
        summary: "Small safe change.",
        categories: {
          architectural: { score: 10, reasons: [] },
          breaking_change: { score: 0, reasons: [] },
          test_coverage: { score: 20, reasons: [] },
          security_sensitive: { score: 0, reasons: [] },
        },
        reasons: [],
        recommendations: [],
      },
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempts: [],
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalCostUsd: "0.001050",
    },
    ...overrides,
  };
}

describe("postCommentStage & postNoticeCommentIfAllowed", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts a comment and persists commentId when run is active and PR is open", async () => {
    const db = {} as DbClient;
    vi.spyOn(runs, "findByIdWithContext").mockResolvedValue({
      id: "run-1",
      pullRequestId: "pr-1",
      repositoryId: 10n,
      headSha: "b".repeat(40),
      status: "running",
      pullRequest: {
        id: "pr-1",
        latestHeadSha: "b".repeat(40),
        state: "open",
      },
    } as Awaited<ReturnType<typeof runs.findByIdWithContext>>);
    vi.spyOn(runs, "findLatestCommentIdForPullRequest").mockResolvedValue(null);
    const setCommentIdSpy = vi.spyOn(runs, "setCommentId").mockResolvedValue(null);

    const mock = createMockGithubClient();
    const ctx = createPipelineCtx({ db, githubClient: mock.client });
    const outcome = await postCommentStage.run(ctx);

    expect(outcome).toBe("completed");
    expect(ctx.commentId).toBe(777n);
    expect(setCommentIdSpy).toHaveBeenCalledWith(db, "run-1", 777n);
    expect(mock.createIssueComment).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: "octo",
        repo: "repo",
        pullNumber: 7,
        body: expect.stringContaining(PR_COMMENT_MARKER) as string,
      }),
    );
  });

  it("skips posting when run is superseded or PR is closed", async () => {
    const db = {} as DbClient;
    vi.spyOn(runs, "findByIdWithContext").mockResolvedValue({
      id: "run-1",
      pullRequestId: "pr-1",
      repositoryId: 10n,
      headSha: "b".repeat(40),
      status: "running",
      pullRequest: {
        id: "pr-1",
        latestHeadSha: "c".repeat(40), // newer SHA exists
        state: "open",
      },
    } as Awaited<ReturnType<typeof runs.findByIdWithContext>>);

    const mock = createMockGithubClient();
    const ctx = createPipelineCtx({ db, githubClient: mock.client });
    const outcome = await postCommentStage.run(ctx);

    expect(outcome).toBe("skipped");
    expect(mock.createIssueComment).not.toHaveBeenCalled();
    expect(mock.updateIssueComment).not.toHaveBeenCalled();
  });

  it("skips posting when PR state is closed", async () => {
    const db = {} as DbClient;
    vi.spyOn(runs, "findByIdWithContext").mockResolvedValue({
      id: "run-1",
      pullRequestId: "pr-1",
      repositoryId: 10n,
      headSha: "b".repeat(40),
      status: "running",
      pullRequest: {
        id: "pr-1",
        latestHeadSha: "b".repeat(40),
        state: "closed",
      },
    } as Awaited<ReturnType<typeof runs.findByIdWithContext>>);

    const mock = createMockGithubClient();
    const ctx = createPipelineCtx({ db, githubClient: mock.client });
    const outcome = await postCommentStage.run(ctx);

    expect(outcome).toBe("skipped");
    expect(mock.createIssueComment).not.toHaveBeenCalled();
  });

  it("posts budget_exceeded notice at most once per UTC day per repository", async () => {
    const db = {} as DbClient;
    vi.spyOn(runs, "findByIdWithContext").mockResolvedValue({
      id: "run-1",
      pullRequestId: "pr-1",
      repositoryId: 10n,
      headSha: "b".repeat(40),
      status: "running",
      pullRequest: {
        id: "pr-1",
        latestHeadSha: "b".repeat(40),
        state: "open",
      },
    } as Awaited<ReturnType<typeof runs.findByIdWithContext>>);
    vi.spyOn(runs, "findLatestCommentIdForPullRequest").mockResolvedValue(null);
    vi.spyOn(runs, "setCommentId").mockResolvedValue(null);
    const budgetSpy = vi
      .spyOn(runs, "hasBudgetNoticeBeenPostedToday")
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const mock = createMockGithubClient();
    const logger = createLogger({ level: "silent" });

    const first = await postNoticeCommentIfAllowed({
      db,
      githubClient: mock.client,
      runId: "run-1",
      owner: "octo",
      repo: "repo",
      pullNumber: 7,
      notice: { kind: "budget_exceeded", headSha: "b".repeat(40) },
      logger,
    });
    expect(first).toBe(777n);

    const second = await postNoticeCommentIfAllowed({
      db,
      githubClient: mock.client,
      runId: "run-1",
      owner: "octo",
      repo: "repo",
      pullNumber: 7,
      notice: { kind: "budget_exceeded", headSha: "b".repeat(40) },
      logger,
    });
    expect(second).toBeNull();
    expect(budgetSpy).toHaveBeenCalledTimes(2);
    expect(mock.createIssueComment).toHaveBeenCalledTimes(1);
  });
});
