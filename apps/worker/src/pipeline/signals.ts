import fs from "node:fs/promises";
import path from "node:path";
import {
  buildAnalysisSignals,
  type BreakingChangeFinding,
  createTreeSitterRegistry,
  detectCoverageGaps,
  type DiffFile,
  diffExportedSurfaces,
  extractExportedSurface,
  getLanguageForFile,
  isTestFile,
  normalizeRepoPath,
  type SupportedLanguage,
} from "@pra/analyzer";
import {
  DEFAULT_MAX_SURFACE_FILE_BYTES,
  DEFAULT_MAX_SURFACE_FILES,
  NotFoundError,
} from "@pra/shared";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

function getSupportedLanguage(file: DiffFile): SupportedLanguage | null {
  const headLang = getLanguageForFile(file.path);
  if (headLang !== null) {
    return headLang;
  }
  if (file.oldPath !== undefined) {
    return getLanguageForFile(file.oldPath);
  }
  return null;
}

async function readHeadFile(
  repoTempDir: string,
  repoRelativePath: string,
  maxBytes: number,
): Promise<string | null> {
  const normalized = normalizeRepoPath(repoRelativePath);
  const rootResolved = path.resolve(repoTempDir);
  const targetResolved = path.resolve(rootResolved, normalized);
  if (targetResolved !== rootResolved && !targetResolved.startsWith(`${rootResolved}${path.sep}`)) {
    return null;
  }

  try {
    const stat = await fs.stat(targetResolved);
    if (!stat.isFile() || stat.size > maxBytes) {
      return null;
    }
    return await fs.readFile(targetResolved, "utf8");
  } catch {
    return null;
  }
}

/**
 * Computes deterministic `AnalysisSignals` (breaking API changes, test coverage gaps,
 * diff stats, and impact summary) for the PR.
 */
export const signalsStage: PipelineStage = {
  name: "signals",
  async run(ctx: PipelineContext): Promise<StageOutcome> {
    const changedFiles = ctx.parsedDiffFiles ?? [];
    const maxSurfaceFiles = ctx.maxSurfaceFiles ?? DEFAULT_MAX_SURFACE_FILES;
    const maxSurfaceFileBytes = ctx.maxSurfaceFileBytes ?? DEFAULT_MAX_SURFACE_FILE_BYTES;

    const coverageGaps = detectCoverageGaps({
      changedFiles,
      graph: ctx.diffOnlyMode ? undefined : ctx.moduleGraph,
    });

    const candidateSurfaceFiles = changedFiles.filter((file) => {
      if (file.status === "added" || file.status === "copied" || file.isBinary) {
        return false;
      }
      if (isTestFile(file.path)) {
        return false;
      }
      if (file.status !== "deleted" && (ctx.diffOnlyMode || ctx.repoTempDir === undefined)) {
        return false;
      }
      return getSupportedLanguage(file) !== null;
    });

    const surfaceTruncated = candidateSurfaceFiles.length > maxSurfaceFiles;
    const filesToInspect = candidateSurfaceFiles.slice(0, maxSurfaceFiles);
    const breakingChanges: BreakingChangeFinding[] = [];
    let baseFetchFailedFiles = 0;

    if (filesToInspect.length > 0) {
      const registry = await createTreeSitterRegistry();

      for (const file of filesToInspect) {
        if (ctx.signal.aborted) {
          break;
        }

        const language = getSupportedLanguage(file);
        if (language === null) {
          continue;
        }

        let headText: string | null = null;
        if (file.status !== "deleted" && ctx.repoTempDir !== undefined) {
          headText = await readHeadFile(ctx.repoTempDir, file.path, maxSurfaceFileBytes);
          if (headText === null) {
            continue;
          }
        }

        const basePath =
          file.status === "renamed" && file.oldPath !== undefined ? file.oldPath : file.path;

        let baseText: string;
        try {
          baseText = await ctx.githubClient.getFileContent({
            owner: ctx.owner,
            repo: ctx.repo,
            path: basePath,
            ref: ctx.baseSha,
          });
        } catch (error: unknown) {
          if (error instanceof NotFoundError) {
            continue;
          }
          baseFetchFailedFiles += 1;
          ctx.logger.warn(
            { runId: ctx.runId, filePath: basePath, err: error },
            "Failed to fetch base file content for surface diff; skipping file",
          );
          continue;
        }

        if (Buffer.byteLength(baseText, "utf8") > maxSurfaceFileBytes) {
          continue;
        }

        const baseSurface = extractExportedSurface(registry, language, baseText);
        const headSurface =
          headText !== null ? extractExportedSurface(registry, language, headText) : null;

        const findings = diffExportedSurfaces(file.path, baseSurface, headSurface);
        breakingChanges.push(...findings);
      }
    }

    ctx.signals = buildAnalysisSignals({
      changedFiles,
      ignoredFileCount: ctx.ignoredDiffFileCount ?? 0,
      impactResult: ctx.impactResult,
      breakingChanges,
      coverageGaps,
      diffOnlyMode: ctx.diffOnlyMode,
      diffOnlyReason: ctx.diffOnlyReason,
      surfaceTruncated,
      baseFetchFailedFiles,
    });

    return "completed";
  },
};
