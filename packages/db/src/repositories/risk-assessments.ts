import type { DbClient } from "../client.js";
import type { Prisma, RiskAssessment, RiskLevel } from "../generated/prisma/client.js";

export interface UpsertRiskAssessmentInput {
  runId: string;
  score: number;
  level: RiskLevel;
  confidence: number;
  summary: string;
  categories: Prisma.InputJsonValue;
  reasons: Prisma.InputJsonValue;
  recommendations: Prisma.InputJsonValue;
  truncated: boolean;
  promptVersion: string;
  schemaVersion: number;
  model: string;
}

/**
 * Idempotently creates or updates the `risk_assessments` row for an analysis run.
 */
export async function upsertForRun(
  db: DbClient,
  input: UpsertRiskAssessmentInput,
): Promise<RiskAssessment> {
  return db.riskAssessment.upsert({
    where: { runId: input.runId },
    create: {
      runId: input.runId,
      score: input.score,
      level: input.level,
      confidence: input.confidence.toFixed(2),
      summary: input.summary,
      categories: input.categories,
      reasons: input.reasons,
      recommendations: input.recommendations,
      truncated: input.truncated,
      promptVersion: input.promptVersion,
      schemaVersion: input.schemaVersion,
      model: input.model,
    },
    update: {
      score: input.score,
      level: input.level,
      confidence: input.confidence.toFixed(2),
      summary: input.summary,
      categories: input.categories,
      reasons: input.reasons,
      recommendations: input.recommendations,
      truncated: input.truncated,
      promptVersion: input.promptVersion,
      schemaVersion: input.schemaVersion,
      model: input.model,
    },
  });
}
