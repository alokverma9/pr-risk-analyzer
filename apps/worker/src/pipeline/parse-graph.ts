import { buildModuleGraphFromDirectory } from "@pra/analyzer";
import {
  DEFAULT_GRAPH_TIME_BUDGET_MS,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_GRAPH_FILES,
} from "@pra/shared";
import type { PipelineContext, PipelineStage, StageOutcome } from "./types.js";

/**
 * Parses allowlisted repository files with tree-sitter and builds a deterministic import graph.
 * Degrades to diff-only mode when file or time caps are hit.
 */
export const parseGraphStage: PipelineStage = {
  name: "parse_graph",
  async run(ctx: PipelineContext): Promise<StageOutcome> {
    if (ctx.diffOnlyMode || ctx.repoTempDir === undefined) {
      return "skipped";
    }

    const graph = await buildModuleGraphFromDirectory(ctx.repoTempDir, {
      maxFiles: ctx.maxGraphFiles ?? DEFAULT_MAX_GRAPH_FILES,
      maxFileBytes: DEFAULT_MAX_FILE_BYTES,
      timeBudgetMs: DEFAULT_GRAPH_TIME_BUDGET_MS,
      onSyntaxError: (filePath) => {
        ctx.logger.warn(
          { runId: ctx.runId, filePath },
          "Syntax error in repository file; skipping file edges",
        );
      },
    });

    ctx.moduleGraph = graph;

    if (graph.truncatedByCap) {
      ctx.diffOnlyMode = true;
      ctx.diffOnlyReason =
        graph.truncationReason === "time_budget" ? "graph_time_budget" : "graph_max_files";
      ctx.logger.warn(
        { runId: ctx.runId, reason: ctx.diffOnlyReason },
        "Module graph exceeded cap; degrading to diff-only mode",
      );
      return "skipped";
    }

    return "completed";
  },
};
