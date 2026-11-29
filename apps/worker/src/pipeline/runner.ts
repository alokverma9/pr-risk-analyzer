import { ERROR_CODES, UpstreamError } from "@pra/shared";
import type { PipelineContext, PipelineStage, StageName, StageTimings } from "./types.js";

export interface RunPipelineOptions {
  beforeStage?: ((stageName: StageName) => Promise<void>) | undefined;
  nowMs?: (() => number) | undefined;
}

export interface RunPipelineResult {
  stageTimings: StageTimings;
  skippedStages: StageName[];
}

/**
 * Executes pipeline stages in order, recording per-stage duration in `stageTimings`.
 * Placeholder stages that return `"skipped"` are tracked in `skippedStages`.
 */
export async function runPipeline(
  stages: readonly PipelineStage[],
  ctx: PipelineContext,
  options?: RunPipelineOptions,
): Promise<RunPipelineResult> {
  const nowMs = options?.nowMs ?? (() => performance.now());
  const stageTimings: StageTimings = {};

  for (const stage of stages) {
    if (ctx.signal.aborted) {
      throw new UpstreamError("Analysis job aborted or timed out", {
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        retryable: true,
      });
    }

    if (options?.beforeStage !== undefined) {
      await options.beforeStage(stage.name);
    }

    const start = nowMs();
    const outcome = await stage.run(ctx);
    const elapsedMs = Math.max(0, Math.round(nowMs() - start));

    if (outcome === "completed") {
      stageTimings[stage.name] = elapsedMs;
      ctx.metrics?.analysisDurationSeconds.observe({ stage: stage.name }, elapsedMs / 1000);
    } else {
      ctx.skippedStages.push(stage.name);
    }
  }

  return {
    stageTimings,
    skippedStages: ctx.skippedStages,
  };
}
