import { describe, expect, it } from "vitest";
import type { ValidatedRiskAssessment } from "@pra/llm";
import { renderNoticeComment, renderSuccessComment } from "./comment-renderer.js";
import { PR_COMMENT_MARKER } from "./comment-sanitizer.js";

function makeAssessment(overrides: Partial<ValidatedRiskAssessment> = {}): ValidatedRiskAssessment {
  return {
    schemaVersion: 1,
    score: 62,
    level: "high",
    confidence: 0.85,
    summary: "Modifies core auth middleware with downstream impact.",
    categories: {
      architectural: { score: 70, reasons: ["Core module"] },
      breaking_change: { score: 40, reasons: ["Signature updated"] },
      test_coverage: { score: 55, reasons: ["Missing test"] },
      security_sensitive: { score: 75, reasons: ["Auth check changed"] },
    },
    reasons: [
      {
        category: "security_sensitive",
        severity: "high",
        file: "src/auth.ts",
        explanation: "Token validation logic changed.",
      },
      {
        category: "architectural",
        severity: "medium",
        file: null,
        explanation: "Touches shared request pipeline.",
      },
    ],
    recommendations: ["Add unit tests for expired tokens.", "Verify downstream callers."],
    ...overrides,
  };
}

describe("comment-renderer (CONTENT.md §1)", () => {
  it("renders a full success comment matching CONTENT.md §1.1", () => {
    const rendered = renderSuccessComment({
      assessment: makeAssessment(),
      impactResult: {
        findings: [
          {
            changedFile: "src/auth.ts",
            impactedFile: "src/routes/login.ts",
            depth: 1,
            isTest: false,
          },
          { changedFile: "src/auth.ts", impactedFile: "src/auth.test.ts", depth: 1, isTest: true },
          { changedFile: "src/b.ts", impactedFile: "src/c.ts", depth: 2, isTest: false },
        ],
        impactedFiles: ["src/routes/login.ts", "src/auth.test.ts", "src/c.ts"],
        truncated: false,
      },
      coverageGaps: ["src/auth.ts", "src/a.ts"],
      evidenceTruncated: true,
      headSha: "abcdef1234567890abcdef1234567890abcdef12",
      durationMs: 4320,
      model: "claude-sonnet-4-5",
      dashboardUrl: "https://pra.example.com/repos/42/runs/run-123",
    });

    expect(rendered).toMatchInlineSnapshot(`
      "<!-- pr-risk-analyzer:v1 -->
      ## PR risk analysis: High risk (62/100)

      Modifies core auth middleware with downstream impact.

      > Note: this PR was large, so only the highest-signal files were sent for scoring.

      | Category | Score | Level |
      |---|---:|---|
      | Architectural impact | 70 | high |
      | Breaking changes | 40 | medium |
      | Test coverage | 55 | high |
      | Security-sensitive changes | 75 | critical |

      ### Why this score
      - **Security-sensitive changes**: Token validation logic changed. (\`src/auth.ts\`)
      - **Architectural impact**: Touches shared request pipeline.

      <details>
      <summary>Impacted downstream modules (3)</summary>

      - \`src/auth.ts\` is imported by:
        - \`src/auth.test.ts\` (depth 1) [test]
        - \`src/routes/login.ts\` (depth 1)
      - \`src/b.ts\` is imported by:
        - \`src/c.ts\` (depth 2)

      </details>

      <details>
      <summary>Test coverage gaps (2)</summary>

      - \`src/a.ts\`: no test changes in this PR and no existing test imports it.
      - \`src/auth.ts\`: no test changes in this PR and no existing test imports it.

      </details>

      ### Suggested actions
      - Add unit tests for expired tokens.
      - Verify downstream callers.

      <sub>Commit \`abcdef1\` · analyzed in 4.3s · model \`claude-sonnet-4-5\` · [View details](https://pra.example.com/repos/42/runs/run-123) · Static analysis is best effort and can miss dynamic imports and runtime coupling. Scores are advisory.</sub>"
    `);
  });

  it("renders all risk level labels and omits empty details blocks", () => {
    const levels = [
      { score: 10, level: "low", label: "Low risk" },
      { score: 30, level: "medium", label: "Medium risk" },
      { score: 55, level: "high", label: "High risk" },
      { score: 85, level: "critical", label: "Critical risk" },
    ] as const;

    for (const item of levels) {
      const rendered = renderSuccessComment({
        assessment: makeAssessment({
          score: item.score,
          level: item.level,
          reasons: [],
          recommendations: [],
        }),
        evidenceTruncated: false,
        headSha: "1234567890",
        durationMs: 1200,
        model: "claude-sonnet-4-5",
        dashboardUrl: "https://pra.example.com/repos/1/runs/1",
      });

      expect(rendered).toContain(`## PR risk analysis: ${item.label} (${String(item.score)}/100)`);
      expect(rendered).not.toContain("<details>");
      expect(rendered).not.toContain("### Why this score");
      expect(rendered).not.toContain("### Suggested actions");
      expect(rendered).not.toContain("Note: this PR was large");
    }
  });

  it("trims lowest-priority sections first when exceeding maxLength", () => {
    const manyFindings = Array.from({ length: 20 }, (_, i) => ({
      changedFile: `src/module-${String(i).padStart(2, "0")}.ts`,
      impactedFile: `src/consumer-${String(i).padStart(2, "0")}.ts`,
      depth: 1,
      isTest: false,
    }));

    const rendered = renderSuccessComment({
      assessment: makeAssessment(),
      impactResult: {
        findings: manyFindings,
        impactedFiles: manyFindings.map((f) => f.impactedFile),
        truncated: false,
      },
      coverageGaps: Array.from({ length: 15 }, (_, i) => `src/gap-${String(i)}.ts`),
      evidenceTruncated: false,
      headSha: "1234567",
      durationMs: 1000,
      model: "claude-sonnet-4-5",
      dashboardUrl: "https://pra.example.com/repos/1/runs/1",
      maxLength: 1400,
    });

    expect(rendered.length).toBeLessThanOrEqual(1400);
    expect(rendered.startsWith(PR_COMMENT_MARKER)).toBe(true);
    expect(rendered).toContain("## PR risk analysis: High risk (62/100)");
    expect(rendered).not.toContain("<summary>Impacted downstream modules");
  });

  it("renders diff_too_large, budget_exceeded, and failed notice templates", () => {
    const diffTooLarge = renderNoticeComment({
      kind: "diff_too_large",
      headSha: "abcdef1234",
      limitDescription: "1024 KB",
      docsUrl: "https://pra.example.com/docs",
    });
    expect(diffTooLarge).toMatchInlineSnapshot(`
      "<!-- pr-risk-analyzer:v1 -->
      ## PR risk analysis: not run

      This pull request is larger than the analyzer's limits (1024 KB), so no score was produced. Consider splitting it into smaller pull requests for a meaningful review.

      <sub>Commit \`abcdef1\` · [Why was this skipped?](https://pra.example.com/docs#limits)</sub>"
    `);

    const budgetExceeded = renderNoticeComment({
      kind: "budget_exceeded",
      headSha: "abcdef1234",
      resetTimeUtc: "00:00",
    });
    expect(budgetExceeded).toMatchInlineSnapshot(`
      "<!-- pr-risk-analyzer:v1 -->
      ## PR risk analysis: paused

      This repository reached its daily analysis budget, so this commit was not scored. Analysis resumes automatically after 00:00 UTC.

      <sub>Commit \`abcdef1\`</sub>"
    `);

    const failed = renderNoticeComment({
      kind: "failed",
      headSha: "abcdef1234",
      runId: "run-999",
    });
    expect(failed).toMatchInlineSnapshot(`
      "<!-- pr-risk-analyzer:v1 -->
      ## PR risk analysis: unavailable

      The analysis could not be completed for this commit. It will be retried automatically on your next push. Reference: \`run-999\`.

      <sub>Commit \`abcdef1\`</sub>"
    `);
  });
});
