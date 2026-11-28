import type { PipelineContext, PipelineStage, StageName, StageOutcome } from "./types.js";

function createPlaceholderStage(name: StageName, targetPhase: number): PipelineStage {
  return {
    name,
    run(ctx: PipelineContext): Promise<StageOutcome> {
      ctx.logger.debug(
        { runId: ctx.runId, stage: name, targetPhase },
        "Skipping unimplemented pipeline stage placeholder",
      );
      return Promise.resolve("skipped");
    },
  };
}

/**
 * Explicit placeholder stages for Phases 6-9.
 * They are skipped without fabricating data until their respective phases are implemented.
 */
export const placeholderStages: readonly PipelineStage[] = [
  createPlaceholderStage("fetch_repo", 6),
  createPlaceholderStage("parse_graph", 6),
  createPlaceholderStage("signals", 7),
  createPlaceholderStage("llm", 8),
  createPlaceholderStage("post_comment", 9),
];
