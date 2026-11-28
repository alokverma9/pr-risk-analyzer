import { DiffTooLargeError } from "@pra/github";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

/**
 * Fetches the PR diff between `baseSha` and `headSha`, falling back to `listPullFiles`
 * when GitHub's compare endpoint rejects the diff as too large (US-08).
 */
export const fetchDiffStage: PipelineStage = {
  name: "fetch_diff",
  async run(ctx: PipelineContext): Promise<StageOutcome> {
    try {
      ctx.diff = await ctx.githubClient.compareDiff({
        owner: ctx.owner,
        repo: ctx.repo,
        base: ctx.baseSha,
        head: ctx.headSha,
      });
      return "completed";
    } catch (error: unknown) {
      if (!(error instanceof DiffTooLargeError)) {
        throw error;
      }

      ctx.logger.info(
        { runId: ctx.runId, baseSha: ctx.baseSha, headSha: ctx.headSha },
        "Compare diff exceeded API limit; falling back to paginated pull files",
      );

      const files = await ctx.githubClient.listPullFiles({
        owner: ctx.owner,
        repo: ctx.repo,
        pullNumber: ctx.pullNumber,
      });

      let totalPatchBytes = 0;
      for (const file of files) {
        if (file.changes > 0 && file.patch === undefined) {
          throw new DiffTooLargeError(
            `Pull request file ${file.filename} patch omitted by GitHub due to size`,
          );
        }
        if (file.patch !== undefined) {
          totalPatchBytes += Buffer.byteLength(file.patch, "utf8");
          if (totalPatchBytes > ctx.maxDiffBytes) {
            throw new DiffTooLargeError(
              `Aggregated pull request patches exceed ${String(ctx.maxDiffBytes)} bytes`,
            );
          }
        }
      }

      ctx.pullFiles = files;
      return "completed";
    }
  },
};
