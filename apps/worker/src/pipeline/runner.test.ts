import { DiffTooLargeError, type GithubInstallationClient } from "@pra/github";
import { createLogger, UpstreamError } from "@pra/shared";
import { describe, expect, it, vi } from "vitest";
import { fetchDiffStage } from "./fetch-diff.js";
import { placeholderStages } from "./placeholders.js";
import { runPipeline } from "./runner.js";
import type { PipelineContext } from "./types.js";

function createMockClient(
  overrides: Partial<GithubInstallationClient> = {},
): GithubInstallationClient {
  return {
    getPullRequest: vi.fn(),
    compareDiff: vi.fn().mockResolvedValue({ diff: "diff --git a/a.ts b/a.ts\n", byteLength: 26 }),
    listPullFiles: vi.fn().mockResolvedValue([]),
    downloadTarballStream: vi.fn(),
    getFileContent: vi.fn(),
    listIssueComments: vi.fn(),
    createIssueComment: vi.fn(),
    updateIssueComment: vi.fn(),
    ...overrides,
  };
}

function createContext(overrides: Partial<PipelineContext> = {}): PipelineContext {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    repositoryId: 1n,
    installationId: 2n,
    owner: "acme",
    repo: "widget",
    pullNumber: 42,
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    maxDiffBytes: 1024,
    githubClient: createMockClient(),
    logger: createLogger({ level: "silent" }),
    signal: new AbortController().signal,
    skippedStages: [],
    ...overrides,
  };
}

describe("pipeline runner & fetch_diff", () => {
  it("records stageTimings for completed stages and tracks skipped placeholder stages", async () => {
    let tick = 100;
    const ctx = createContext();

    const result = await runPipeline([fetchDiffStage, ...placeholderStages], ctx, {
      nowMs: () => {
        tick += 15;
        return tick;
      },
    });

    expect(ctx.diff?.byteLength).toBe(26);
    expect(result.stageTimings).toEqual({ fetch_diff: 15 });
    expect(result.skippedStages).toEqual([
      "fetch_repo",
      "parse_graph",
      "signals",
      "llm",
      "post_comment",
    ]);
  });

  it("falls back to listPullFiles when compareDiff throws DiffTooLargeError", async () => {
    const githubClient = createMockClient({
      compareDiff: vi.fn().mockRejectedValue(new DiffTooLargeError("too large")),
      listPullFiles: vi.fn().mockResolvedValue([
        {
          filename: "src/index.ts",
          status: "modified",
          additions: 2,
          deletions: 1,
          changes: 3,
          patch: "@@ -1 +1 @@\n-a\n+b",
        },
      ]),
    });

    const ctx = createContext({ githubClient });
    const outcome = await fetchDiffStage.run(ctx);

    expect(outcome).toBe("completed");
    expect(ctx.pullFiles).toHaveLength(1);
  });

  it("throws DiffTooLargeError when fallback pull files omit patch or exceed maxDiffBytes", async () => {
    const omittedPatchClient = createMockClient({
      compareDiff: vi.fn().mockRejectedValue(new DiffTooLargeError("too large")),
      listPullFiles: vi.fn().mockResolvedValue([
        {
          filename: "src/big.ts",
          status: "modified",
          additions: 500,
          deletions: 0,
          changes: 500,
        },
      ]),
    });

    await expect(
      fetchDiffStage.run(createContext({ githubClient: omittedPatchClient })),
    ).rejects.toBeInstanceOf(DiffTooLargeError);

    const oversizedPatchClient = createMockClient({
      compareDiff: vi.fn().mockRejectedValue(new DiffTooLargeError("too large")),
      listPullFiles: vi.fn().mockResolvedValue([
        {
          filename: "src/big.ts",
          status: "modified",
          additions: 10,
          deletions: 0,
          changes: 10,
          patch: "x".repeat(200),
        },
      ]),
    });

    await expect(
      fetchDiffStage.run(createContext({ githubClient: oversizedPatchClient, maxDiffBytes: 50 })),
    ).rejects.toBeInstanceOf(DiffTooLargeError);
  });

  it("aborts pipeline execution when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("timeout"));
    const ctx = createContext({ signal: controller.signal });

    await expect(runPipeline([fetchDiffStage], ctx)).rejects.toBeInstanceOf(UpstreamError);
  });
});
