import {
  computeDownstreamImpact,
  type DiffFile,
  filterIgnoredDiffFiles,
  normalizeRepoPath,
  parseUnifiedDiff,
} from "@pra/analyzer";
import { impactFindings } from "@pra/db";
import { DEFAULT_IMPACT_MAX_DEPTH, DEFAULT_IMPACT_MAX_NODES } from "@pra/shared";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

function extractChangedFiles(ctx: PipelineContext): {
  included: DiffFile[];
  ignoredCount: number;
} {
  if (ctx.diff !== undefined) {
    const parsed = parseUnifiedDiff(ctx.diff.diff);
    const filtered = filterIgnoredDiffFiles(parsed.files);
    return { included: filtered.included, ignoredCount: filtered.ignoredPaths.length };
  }

  if (ctx.pullFiles !== undefined) {
    const mapped: DiffFile[] = ctx.pullFiles.map((file) => ({
      path: normalizeRepoPath(file.filename),
      oldPath:
        file.previousFilename !== undefined ? normalizeRepoPath(file.previousFilename) : undefined,
      status:
        file.status === "added" ||
        file.status === "removed" ||
        file.status === "renamed" ||
        file.status === "copied"
          ? file.status === "removed"
            ? "deleted"
            : file.status
          : "modified",
      isBinary: file.changes > 0 && file.patch === undefined,
      additions: file.additions,
      deletions: file.deletions,
      hunks: [],
    }));
    const filtered = filterIgnoredDiffFiles(mapped);
    return { included: filtered.included, ignoredCount: filtered.ignoredPaths.length };
  }

  return { included: [], ignoredCount: 0 };
}

/**
 * Computes reverse-BFS downstream impact from changed files and persists capped `impact_findings`.
 */
export const impactStage: PipelineStage = {
  name: "impact",
  async run(ctx: PipelineContext): Promise<StageOutcome> {
    const { included: diffFiles, ignoredCount } = extractChangedFiles(ctx);
    ctx.parsedDiffFiles = diffFiles;
    ctx.ignoredDiffFileCount = ignoredCount;

    if (ctx.diffOnlyMode || ctx.moduleGraph === undefined) {
      return "skipped";
    }

    const changedPaths = diffFiles
      .filter((file) => file.status !== "deleted")
      .map((file) => file.path);

    const maxDepth = ctx.impactMaxDepth ?? DEFAULT_IMPACT_MAX_DEPTH;
    const maxNodes = ctx.impactMaxNodes ?? DEFAULT_IMPACT_MAX_NODES;

    const result = computeDownstreamImpact(ctx.moduleGraph, changedPaths, {
      maxDepth,
      maxNodes,
    });
    ctx.impactResult = result;

    if (ctx.db !== undefined) {
      await impactFindings.replaceForRun(ctx.db, {
        runId: ctx.runId,
        findings: result.findings,
        maxNodes,
      });
    }

    return "completed";
  },
};
