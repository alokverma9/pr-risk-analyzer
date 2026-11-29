import { type DbClient } from "@pra/db";
import type { GithubInstallationClient } from "@pra/github";
import type { RiskEvidence, RiskScorer, ScoreOptions, ScoreResult } from "@pra/llm";
import { createLogger } from "@pra/shared";
import { describe, expect, it, vi } from "vitest";
import { BudgetExceededError, getUtcDayStart, llmStage } from "./llm.js";
import type { PipelineContext } from "./types.js";

function makeContext(overrides: Partial<PipelineContext> = {}): PipelineContext {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    repositoryId: 42n,
    installationId: 99n,
    owner: "acme",
    repo: "web",
    pullNumber: 12,
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    maxDiffBytes: 1_048_576,
    dailyTokenBudget: 1_000,
    githubClient: {} as GithubInstallationClient,
    logger: createLogger({ level: "silent" }),
    signal: new AbortController().signal,
    diffOnlyMode: false,
    skippedStages: [],
    ...overrides,
  };
}

describe("llmStage", () => {
  it("computes UTC day start accurately", () => {
    const start = getUtcDayStart(new Date("2026-11-28T18:45:12.123Z"));
    expect(start.toISOString()).toBe("2026-11-28T00:00:00.000Z");
  });

  it("throws BudgetExceededError when repository UTC daily tokens reach budget", async () => {
    const aggregate = vi.fn().mockResolvedValue({
      _sum: { inputTokens: 800, outputTokens: 200 },
    });
    const scorerSpy = vi.fn();

    const db = {
      llmUsage: { aggregate },
    } as unknown as DbClient;

    const riskScorer: RiskScorer = {
      provider: "anthropic",
      score: scorerSpy,
    };

    const ctx = makeContext({ db, riskScorer, dailyTokenBudget: 1_000 });
    await expect(llmStage.run(ctx)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(scorerSpy).not.toHaveBeenCalled();
  });

  it("records usage for every attempt and upserts risk assessment on success", async () => {
    const aggregate = vi.fn().mockResolvedValue({
      _sum: { inputTokens: 100, outputTokens: 50 },
    });
    const createUsage = vi.fn().mockResolvedValue({});
    const upsertAssessment = vi.fn().mockResolvedValue({});

    const db = {
      llmUsage: { aggregate, create: createUsage },
      riskAssessment: { upsert: upsertAssessment },
    } as unknown as DbClient;

    const scoreResult: ScoreResult = {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      totalInputTokens: 500,
      totalOutputTokens: 120,
      totalCostUsd: "0.003300",
      attempts: [
        {
          attempt: 1,
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          promptVersion: "v1",
          inputTokens: 500,
          outputTokens: 120,
          costUsd: "0.003300",
          latencyMs: 320,
          status: "ok",
        },
      ],
      assessment: {
        schemaVersion: 1,
        score: 35,
        level: "medium",
        confidence: 0.9,
        summary: "Moderate localized update.",
        categories: {
          architectural: { score: 20, reasons: ["Localized"] },
          breaking_change: { score: 0, reasons: [] },
          test_coverage: { score: 40, reasons: ["Covered"] },
          security_sensitive: { score: 0, reasons: [] },
        },
        reasons: [],
        recommendations: [],
      },
    };

    const riskScorer: RiskScorer = {
      provider: "anthropic",
      score: vi.fn().mockImplementation(async (_evidence: RiskEvidence, options?: ScoreOptions) => {
        const firstAttempt = scoreResult.attempts[0];
        if (firstAttempt !== undefined) {
          await options?.onAttempt?.(firstAttempt);
        }
        return scoreResult;
      }),
    };

    const ctx = makeContext({ db, riskScorer, dailyTokenBudget: 10_000 });
    const outcome = await llmStage.run(ctx);

    expect(outcome).toBe("completed");
    expect(createUsage).toHaveBeenCalledTimes(1);
    expect(upsertAssessment).toHaveBeenCalledTimes(1);
    expect(ctx.riskAssessment?.score).toBe(35);
    expect(ctx.riskAssessment?.level).toBe("medium");
  });
});
