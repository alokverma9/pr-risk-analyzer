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
 * Explicit placeholder stage for Phase 9.
 * It is skipped without fabricating data until Phase 9 is implemented.
 */
export const placeholderStages: readonly PipelineStage[] = [
  createPlaceholderStage("post_comment", 9),
];
