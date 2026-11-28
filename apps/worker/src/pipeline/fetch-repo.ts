import fs from "node:fs/promises";
import { createSecureTempDir, extractTarballToDir, TarLimitExceededError } from "@pra/github";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_GRAPH_FILES,
  DEFAULT_MAX_TARBALL_MB,
} from "@pra/shared";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

/**
 * Downloads the repository tarball at `headSha` and safely extracts allowlisted files
 * into a 0700 temp directory. Degrades to diff-only mode if tarball caps are exceeded (US-13).
 */
export const fetchRepoStage: PipelineStage = {
  name: "fetch_repo",
  async run(ctx: PipelineContext): Promise<StageOutcome> {
    const maxTotalBytes = (ctx.maxTarballMb ?? DEFAULT_MAX_TARBALL_MB) * 1024 * 1024;
    const maxFiles = ctx.maxGraphFiles ?? DEFAULT_MAX_GRAPH_FILES;
    const tempDir = await createSecureTempDir();
    ctx.repoTempDir = tempDir;

    try {
      const stream = await ctx.githubClient.downloadTarballStream({
        owner: ctx.owner,
        repo: ctx.repo,
        ref: ctx.headSha,
      });

      const extracted = await extractTarballToDir(stream, tempDir, {
        maxTotalBytes,
        maxFiles,
        maxFileBytes: DEFAULT_MAX_FILE_BYTES,
        signal: ctx.signal,
      });

      ctx.extractedRepo = extracted;
      return "completed";
    } catch (error: unknown) {
      if (error instanceof TarLimitExceededError) {
        ctx.diffOnlyMode = true;
        ctx.diffOnlyReason = "tarball_cap_exceeded";
        ctx.logger.warn(
          { runId: ctx.runId, err: error.message },
          "Tarball exceeded configured caps; degrading to diff-only mode",
        );
        await fs.rm(tempDir, { recursive: true, force: true });
        ctx.repoTempDir = undefined;
        return "skipped";
      }

      throw error;
    }
  },
};
