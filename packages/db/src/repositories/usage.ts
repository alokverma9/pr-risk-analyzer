import type { DbClient } from "../client.js";
import type { LlmCallStatus, LlmUsage } from "../generated/prisma/client.js";

export interface RecordUsageInput {
  runId: string;
  repositoryId: bigint;
  provider: string;
  model: string;
  promptVersion: string;
  attempt: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: string | number;
  latencyMs: number;
  status: LlmCallStatus;
}

export interface SumTokensSinceInput {
  repositoryId: bigint;
  since: Date;
  until?: Date | undefined;
}

export interface TokenUsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/**
 * Persists a single LLM call attempt's token usage, cost, latency, and outcome.
 */
export async function record(db: DbClient, input: RecordUsageInput): Promise<LlmUsage> {
  return db.llmUsage.create({
    data: {
      runId: input.runId,
      repositoryId: input.repositoryId,
      provider: input.provider,
      model: input.model,
      promptVersion: input.promptVersion,
      attempt: input.attempt,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      costUsd: input.costUsd,
      latencyMs: input.latencyMs,
      status: input.status,
    },
  });
}

/**
 * Sums input and output tokens recorded for a repository since `since` (optionally bounded by `until`).
 */
export async function sumTokensSince(
  db: DbClient,
  input: SumTokensSinceInput,
): Promise<TokenUsageTotals> {
  const aggregate = await db.llmUsage.aggregate({
    where: {
      repositoryId: input.repositoryId,
      createdAt: {
        gte: input.since,
        ...(input.until !== undefined ? { lt: input.until } : {}),
      },
    },
    _sum: {
      inputTokens: true,
      outputTokens: true,
    },
  });

  const inputTokens = aggregate._sum.inputTokens ?? 0;
  const outputTokens = aggregate._sum.outputTokens ?? 0;

  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
  };
}
