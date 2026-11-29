import { describe, expect, it } from "vitest";
import {
  clampConfidence,
  clampScore,
  deriveRiskLevel,
  RISK_ASSESSMENT_SCHEMA_VERSION,
  riskAssessmentJsonSchema,
  validateRiskAssessment,
} from "./schema.js";

function makeValidOutput(overrides: Record<string, unknown> = {}) {
  return {
    score: 52,
    confidence: 0.875,
    summary: "Modifies core auth middleware with missing tests.",
    categories: {
      architectural: { score: 45, reasons: ["Touches shared middleware"] },
      breaking_change: { score: 60, reasons: ["Changes exported signature"] },
      test_coverage: { score: 70, reasons: ["No tests updated"] },
      security_sensitive: { score: 50, reasons: ["Auth path modified"] },
    },
    reasons: [
      {
        category: "breaking_change",
        severity: "high",
        file: "src/auth.ts",
        explanation: "Removed optional parameter default.",
      },
    ],
    recommendations: ["Add integration test for auth middleware."],
    ...overrides,
  };
}

describe("schema", () => {
  it("derives risk level server-side from score thresholds", () => {
    expect(deriveRiskLevel(0)).toBe("low");
    expect(deriveRiskLevel(24)).toBe("low");
    expect(deriveRiskLevel(25)).toBe("medium");
    expect(deriveRiskLevel(49)).toBe("medium");
    expect(deriveRiskLevel(50)).toBe("high");
    expect(deriveRiskLevel(74)).toBe("high");
    expect(deriveRiskLevel(75)).toBe("critical");
    expect(deriveRiskLevel(100)).toBe("critical");
  });

  it("clamps scores and confidence defensively", () => {
    expect(clampScore(-10)).toBe(0);
    expect(clampScore(105)).toBe(100);
    expect(clampScore(49.6)).toBe(50);
    expect(clampScore(Number.NaN)).toBe(0);

    expect(clampConfidence(-0.2)).toBe(0);
    expect(clampConfidence(1.5)).toBe(1);
    expect(clampConfidence(0.876)).toBe(0.88);
    expect(clampConfidence(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("validates and normalizes a valid assessment", () => {
    const result = validateRiskAssessment(makeValidOutput());
    expect(result.schemaVersion).toBe(RISK_ASSESSMENT_SCHEMA_VERSION);
    expect(result.score).toBe(52);
    expect(result.level).toBe("high");
    expect(result.confidence).toBe(0.88);
  });

  it("rejects summary > 400 chars, > 8 reasons, and > 5 recommendations", () => {
    expect(() => validateRiskAssessment(makeValidOutput({ summary: "x".repeat(401) }))).toThrow();
    expect(() =>
      validateRiskAssessment(
        makeValidOutput({
          reasons: Array.from({ length: 9 }, (_, i) => ({
            category: "architectural",
            severity: "low",
            file: `file-${String(i)}.ts`,
            explanation: "Reason",
          })),
        }),
      ),
    ).toThrow();
    expect(() =>
      validateRiskAssessment(
        makeValidOutput({
          recommendations: ["1", "2", "3", "4", "5", "6"],
        }),
      ),
    ).toThrow();
  });

  it("exports a JSON Schema object for forced tool use", () => {
    expect(riskAssessmentJsonSchema["type"]).toBe("object");
    expect(riskAssessmentJsonSchema["properties"]).toBeDefined();
  });
});
