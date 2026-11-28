import fs from "node:fs/promises";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { analysisSignalsSchema } from "@pra/analyzer";
import { DiffTooLargeError, type GithubInstallationClient } from "@pra/github";
import { createLogger, NotFoundError, UpstreamError } from "@pra/shared";
import { describe, expect, it, vi } from "vitest";
import { fetchDiffStage } from "./fetch-diff.js";
import { fetchRepoStage } from "./fetch-repo.js";
import { impactStage } from "./impact.js";
import { parseGraphStage } from "./parse-graph.js";
import { placeholderStages } from "./placeholders.js";
import { runPipeline } from "./runner.js";
import { signalsStage } from "./signals.js";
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
    diffOnlyMode: false,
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
    expect(result.skippedStages).toEqual(["llm", "post_comment"]);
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

  it("degrades to diff-only mode when tarball exceeds maxGraphFiles cap", async () => {
    const createTarGz = (entries: Array<{ name: string; content: string }>): Buffer => {
      const blocks: Buffer[] = [];
      for (const entry of entries) {
        const body = Buffer.from(entry.content, "utf8");
        const header = Buffer.alloc(512);
        header.write(entry.name, 0, "utf8");
        header.write("0000644\0", 100, "utf8");
        header.write("0000000\0", 108, "utf8");
        header.write("0000000\0", 116, "utf8");
        header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, "utf8");
        header.write("00000000000\0", 136, "utf8");
        header.fill(" ", 148, 156);
        header.write("0", 156, "utf8");
        let sum = 0;
        for (const byte of header) {
          sum += byte;
        }
        header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
        blocks.push(header);
        if (body.length > 0) {
          blocks.push(body);
          const rem = body.length % 512;
          if (rem !== 0) {
            blocks.push(Buffer.alloc(512 - rem));
          }
        }
      }
      blocks.push(Buffer.alloc(1024));
      return zlib.gzipSync(Buffer.concat(blocks));
    };

    const tarGz = createTarGz([
      { name: "top/src/a.ts", content: "export const a = 1;\n" },
      { name: "top/src/b.ts", content: 'import { a } from "./a";\nexport const b = a;\n' },
    ]);

    const ctx = createContext({
      maxGraphFiles: 1,
      githubClient: createMockClient({
        downloadTarballStream: vi.fn().mockResolvedValue(Readable.from([tarGz])),
      }),
    });

    const result = await runPipeline(
      [fetchDiffStage, fetchRepoStage, parseGraphStage, impactStage],
      ctx,
    );

    expect(ctx.diffOnlyMode).toBe(true);
    expect(ctx.diffOnlyReason).toBe("tarball_cap_exceeded");
    expect(ctx.repoTempDir).toBeUndefined();
    expect(result.skippedStages).toEqual(["fetch_repo", "parse_graph", "impact"]);
  });

  it("extracts repo, parses graph, computes impact, and cleans up temp dir", async () => {
    const createTarGz = (entries: Array<{ name: string; content: string }>): Buffer => {
      const blocks: Buffer[] = [];
      for (const entry of entries) {
        const body = Buffer.from(entry.content, "utf8");
        const header = Buffer.alloc(512);
        header.write(entry.name, 0, "utf8");
        header.write("0000644\0", 100, "utf8");
        header.write("0000000\0", 108, "utf8");
        header.write("0000000\0", 116, "utf8");
        header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, "utf8");
        header.write("00000000000\0", 136, "utf8");
        header.fill(" ", 148, 156);
        header.write("0", 156, "utf8");
        let sum = 0;
        for (const byte of header) {
          sum += byte;
        }
        header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
        blocks.push(header);
        if (body.length > 0) {
          blocks.push(body);
          const rem = body.length % 512;
          if (rem !== 0) {
            blocks.push(Buffer.alloc(512 - rem));
          }
        }
      }
      blocks.push(Buffer.alloc(1024));
      return zlib.gzipSync(Buffer.concat(blocks));
    };

    const tarGz = createTarGz([
      { name: "top/src/a.ts", content: "export const a = 1;\n" },
      { name: "top/src/b.ts", content: 'import { a } from "./a";\nexport const b = a;\n' },
    ]);

    const ctx = createContext({
      githubClient: createMockClient({
        compareDiff: vi.fn().mockResolvedValue({
          diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-export const a = 1;\n+export const a = 2;\n",
          byteLength: 100,
        }),
        downloadTarballStream: vi.fn().mockResolvedValue(Readable.from([tarGz])),
      }),
    });

    try {
      const result = await runPipeline(
        [fetchDiffStage, fetchRepoStage, parseGraphStage, impactStage],
        ctx,
      );

      expect(ctx.diffOnlyMode).toBe(false);
      expect(result.skippedStages).toEqual([]);
      expect(ctx.impactResult?.findings).toEqual([
        {
          changedFile: "src/a.ts",
          impactedFile: "src/b.ts",
          depth: 1,
          isTest: false,
        },
      ]);
    } finally {
      if (ctx.repoTempDir !== undefined) {
        await fs.rm(ctx.repoTempDir, { recursive: true, force: true });
      }
    }
  });

  it("runs signals stage to detect breaking changes, coverage gaps, and validated AnalysisSignals", async () => {
    const createTarGz = (entries: Array<{ name: string; content: string }>): Buffer => {
      const blocks: Buffer[] = [];
      for (const entry of entries) {
        const body = Buffer.from(entry.content, "utf8");
        const header = Buffer.alloc(512);
        header.write(entry.name, 0, "utf8");
        header.write("0000644\0", 100, "utf8");
        header.write("0000000\0", 108, "utf8");
        header.write("0000000\0", 116, "utf8");
        header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, "utf8");
        header.write("00000000000\0", 136, "utf8");
        header.fill(" ", 148, 156);
        header.write("0", 156, "utf8");
        let sum = 0;
        for (const byte of header) {
          sum += byte;
        }
        header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
        blocks.push(header);
        if (body.length > 0) {
          blocks.push(body);
          const rem = body.length % 512;
          if (rem !== 0) {
            blocks.push(Buffer.alloc(512 - rem));
          }
        }
      }
      blocks.push(Buffer.alloc(1024));
      return zlib.gzipSync(Buffer.concat(blocks));
    };

    const tarGz = createTarGz([
      {
        name: "top/src/api.ts",
        content: "export function compute(x: number, y: number): number { return x + y; }\n",
      },
      {
        name: "top/src/consumer.ts",
        content: 'import { compute } from "./api";\nexport const v = compute(1, 2);\n',
      },
    ]);

    const getFileContent = vi.fn().mockImplementation(({ path }: { path: string }) => {
      if (path === "src/api.ts") {
        return Promise.resolve("export function compute(x: number): number { return x; }\n");
      }
      return Promise.reject(new NotFoundError("not found"));
    });

    const ctx = createContext({
      githubClient: createMockClient({
        compareDiff: vi.fn().mockResolvedValue({
          diff: "diff --git a/src/api.ts b/src/api.ts\n--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1 +1 @@\n-export function compute(x: number): number { return x; }\n+export function compute(x: number, y: number): number { return x + y; }\n",
          byteLength: 140,
        }),
        downloadTarballStream: vi.fn().mockResolvedValue(Readable.from([tarGz])),
        getFileContent,
      }),
    });

    try {
      const result = await runPipeline(
        [fetchDiffStage, fetchRepoStage, parseGraphStage, impactStage, signalsStage],
        ctx,
      );

      expect(result.stageTimings.signals).toBeTypeOf("number");
      expect(ctx.signals).toBeDefined();
      expect(analysisSignalsSchema.safeParse(ctx.signals).success).toBe(true);
      expect(ctx.signals?.breakingChanges).toMatchObject([
        { file: "src/api.ts", kind: "signature_change", symbol: "compute" },
      ]);
      expect(ctx.signals?.coverageGaps.gaps).toEqual(["src/api.ts"]);
      expect(getFileContent).toHaveBeenCalledWith({
        owner: "acme",
        repo: "widget",
        path: "src/api.ts",
        ref: ctx.baseSha,
      });
    } finally {
      if (ctx.repoTempDir !== undefined) {
        await fs.rm(ctx.repoTempDir, { recursive: true, force: true });
      }
    }
  });
});
