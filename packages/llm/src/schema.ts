import { z } from "zod";

export const RISK_ASSESSMENT_SCHEMA_VERSION = 1 as const;

export const RISK_CATEGORIES = [
  "architectural",
  "breaking_change",
  "test_coverage",
  "security_sensitive",
] as const;

export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;

export type RiskLevel = (typeof RISK_LEVELS)[number];

export const riskCategorySchema = z.enum(RISK_CATEGORIES);
export const riskLevelSchema = z.enum(RISK_LEVELS);

export const categoryAssessmentSchema = z.object({
  score: z.number().min(0).max(100),
  reasons: z.array(z.string().trim().min(1).max(300)).max(5),
});

export const riskReasonSchema = z.object({
  category: riskCategorySchema,
  severity: riskLevelSchema,
  file: z.string().trim().min(1).max(500).nullable(),
  explanation: z.string().trim().min(1).max(400),
});

export const riskAssessmentOutputSchema = z.object({
  score: z.number().min(0).max(100),
  confidence: z.number().min(0).max(1),
  summary: z.string().trim().min(1).max(400),
  categories: z.object({
    architectural: categoryAssessmentSchema,
    breaking_change: categoryAssessmentSchema,
    test_coverage: categoryAssessmentSchema,
    security_sensitive: categoryAssessmentSchema,
  }),
  reasons: z.array(riskReasonSchema).max(8),
  recommendations: z.array(z.string().trim().min(1).max(300)).max(5),
});

export type RawRiskAssessmentOutput = z.infer<typeof riskAssessmentOutputSchema>;

export type NormalizedCategoryAssessment = {
  score: number;
  reasons: string[];
};

export type ValidatedRiskAssessment = {
  schemaVersion: typeof RISK_ASSESSMENT_SCHEMA_VERSION;
  score: number;
  level: RiskLevel;
  confidence: number;
  summary: string;
  categories: {
    architectural: NormalizedCategoryAssessment;
    breaking_change: NormalizedCategoryAssessment;
    test_coverage: NormalizedCategoryAssessment;
    security_sensitive: NormalizedCategoryAssessment;
  };
  reasons: Array<{
    category: RiskCategory;
    severity: RiskLevel;
    file: string | null;
    explanation: string;
  }>;
  recommendations: string[];
};

/**
 * Derives the canonical risk level server-side from a 0..100 score.
 * Never trust a model-supplied risk level.
 */
export function deriveRiskLevel(score: number): RiskLevel {
  const clamped = clampScore(score);
  if (clamped >= 75) {
    return "critical";
  }
  if (clamped >= 50) {
    return "high";
  }
  if (clamped >= 25) {
    return "medium";
  }
  return "low";
}

/** Clamps a numeric score to an integer in [0, 100]. */
export function clampScore(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** Clamps confidence to [0, 1] rounded to 2 decimal places. */
export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped * 100) / 100;
}

/**
 * Validates unknown tool output against `riskAssessmentOutputSchema`,
 * clamps numeric values, and derives `level` server-side.
 */
export function validateRiskAssessment(input: unknown): ValidatedRiskAssessment {
  const parsed = riskAssessmentOutputSchema.parse(input);
  const score = clampScore(parsed.score);

  return {
    schemaVersion: RISK_ASSESSMENT_SCHEMA_VERSION,
    score,
    level: deriveRiskLevel(score),
    confidence: clampConfidence(parsed.confidence),
    summary: parsed.summary,
    categories: {
      architectural: {
        score: clampScore(parsed.categories.architectural.score),
        reasons: parsed.categories.architectural.reasons,
      },
      breaking_change: {
        score: clampScore(parsed.categories.breaking_change.score),
        reasons: parsed.categories.breaking_change.reasons,
      },
      test_coverage: {
        score: clampScore(parsed.categories.test_coverage.score),
        reasons: parsed.categories.test_coverage.reasons,
      },
      security_sensitive: {
        score: clampScore(parsed.categories.security_sensitive.score),
        reasons: parsed.categories.security_sensitive.reasons,
      },
    },
    reasons: parsed.reasons,
    recommendations: parsed.recommendations,
  };
}

/**
 * JSON Schema derived from `riskAssessmentOutputSchema` for forced Anthropic tool use.
 */
export const riskAssessmentJsonSchema: Record<string, unknown> = z.toJSONSchema(
  riskAssessmentOutputSchema,
);
