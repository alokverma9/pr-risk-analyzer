import type { ImpactResult } from "@pra/analyzer";
import {
  deriveRiskLevel,
  type RiskCategory,
  type RiskLevel,
  type ValidatedRiskAssessment,
} from "@pra/llm";
import {
  PR_COMMENT_MARKER,
  PR_COMMENT_MAX_LENGTH,
  sanitizeCommentMarkdown,
  sanitizeInlineText,
} from "./comment-sanitizer.js";

const MAX_REASONS = 8;
const MAX_RECOMMENDATIONS = 5;
const DEFAULT_MAX_IMPACTED_FILES = 10;
const DEFAULT_MAX_IMPACTED_PER_FILE = 8;

const LEVEL_LABELS: Record<RiskLevel, string> = {
  low: "Low risk",
  medium: "Medium risk",
  high: "High risk",
  critical: "Critical risk",
};

const CATEGORY_LABELS: Record<RiskCategory, string> = {
  architectural: "Architectural impact",
  breaking_change: "Breaking changes",
  test_coverage: "Test coverage",
  security_sensitive: "Security-sensitive changes",
};

const CATEGORY_ORDER: readonly RiskCategory[] = [
  "architectural",
  "breaking_change",
  "test_coverage",
  "security_sensitive",
];

export interface RenderSuccessCommentInput {
  assessment: ValidatedRiskAssessment;
  impactResult?: ImpactResult | undefined;
  coverageGaps?: readonly string[] | undefined;
  evidenceTruncated: boolean;
  headSha: string;
  durationMs: number;
  model: string;
  dashboardUrl: string;
  maxLength?: number | undefined;
}

export type RenderNoticeInput =
  | {
      kind: "diff_too_large";
      headSha: string;
      limitDescription: string;
      docsUrl: string;
    }
  | {
      kind: "budget_exceeded";
      headSha: string;
      resetTimeUtc?: string | undefined;
    }
  | {
      kind: "failed";
      headSha: string;
      runId: string;
    };

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function formatShortSha(sha: string): string {
  return sanitizeInlineText(sha.slice(0, 7));
}

function formatDurationSeconds(durationMs: number): string {
  const clampedMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  return (clampedMs / 1000).toFixed(1);
}

interface GroupedImpactEntry {
  changedFile: string;
  items: Array<{
    impactedFile: string;
    depth: number;
    isTest: boolean;
  }>;
}

function groupImpactFindings(impactResult: ImpactResult): GroupedImpactEntry[] {
  const byChanged = new Map<string, GroupedImpactEntry["items"]>();

  for (const finding of impactResult.findings) {
    const existing = byChanged.get(finding.changedFile) ?? [];
    existing.push({
      impactedFile: finding.impactedFile,
      depth: finding.depth,
      isTest: finding.isTest,
    });
    byChanged.set(finding.changedFile, existing);
  }

  const groups: GroupedImpactEntry[] = [];
  for (const [changedFile, items] of byChanged.entries()) {
    const sortedItems = [...items].sort((a, b) => {
      if (a.depth !== b.depth) {
        return a.depth - b.depth;
      }
      return compareAscii(a.impactedFile, b.impactedFile);
    });
    groups.push({ changedFile, items: sortedItems });
  }

  return groups.sort((a, b) => {
    if (a.items.length !== b.items.length) {
      return b.items.length - a.items.length;
    }
    return compareAscii(a.changedFile, b.changedFile);
  });
}

function renderImpactSection(
  impactResult: ImpactResult | undefined,
  maxFiles: number,
  maxPerFile: number,
): string | null {
  if (impactResult === undefined || impactResult.impactedFiles.length === 0 || maxFiles <= 0) {
    return null;
  }

  const groups = groupImpactFindings(impactResult);
  if (groups.length === 0) {
    return null;
  }

  const slicedGroups = groups.slice(0, maxFiles);
  let truncated = impactResult.truncated || groups.length > maxFiles;

  const lines: string[] = [];
  for (const group of slicedGroups) {
    const slicedItems = group.items.slice(0, maxPerFile);
    if (group.items.length > maxPerFile) {
      truncated = true;
    }
    lines.push(`- \`${sanitizeInlineText(group.changedFile)}\` is imported by:`);
    for (const item of slicedItems) {
      const testTag = item.isTest ? " [test]" : "";
      lines.push(
        `  - \`${sanitizeInlineText(item.impactedFile)}\` (depth ${String(item.depth)})${testTag}`,
      );
    }
  }

  const truncatedSuffix = truncated ? ", truncated" : "";
  return [
    "<details>",
    `<summary>Impacted downstream modules (${String(impactResult.impactedFiles.length)}${truncatedSuffix})</summary>`,
    "",
    ...lines,
    "",
    "</details>",
  ].join("\n");
}

function renderCoverageGapsSection(coverageGaps: readonly string[] | undefined): string | null {
  if (coverageGaps === undefined || coverageGaps.length === 0) {
    return null;
  }

  const sortedGaps = [...new Set(coverageGaps)].sort(compareAscii);
  const lines = sortedGaps.map(
    (file) =>
      `- \`${sanitizeInlineText(file)}\`: no test changes in this PR and no existing test imports it.`,
  );

  return [
    "<details>",
    `<summary>Test coverage gaps (${String(sortedGaps.length)})</summary>`,
    "",
    ...lines,
    "",
    "</details>",
  ].join("\n");
}

function renderSuccessBody(
  input: RenderSuccessCommentInput,
  options: {
    includeImpacted: boolean;
    maxImpactedFiles: number;
    maxImpactedPerFile: number;
    includeCoverageGaps: boolean;
    includeRecommendations: boolean;
    maxReasons: number;
  },
): string {
  const { assessment } = input;
  const levelLabel = LEVEL_LABELS[assessment.level];
  const shortSha = formatShortSha(input.headSha);
  const durationSeconds = formatDurationSeconds(input.durationMs);
  const model = sanitizeInlineText(input.model);
  const summary = sanitizeInlineText(assessment.summary);

  const blocks: string[] = [
    PR_COMMENT_MARKER,
    `## PR risk analysis: ${levelLabel} (${String(assessment.score)}/100)`,
    "",
    summary,
  ];

  if (input.evidenceTruncated) {
    blocks.push(
      "",
      "> Note: this PR was large, so only the highest-signal files were sent for scoring.",
    );
  }

  blocks.push("", "| Category | Score | Level |", "|---|---:|---|");
  for (const key of CATEGORY_ORDER) {
    const category = assessment.categories[key];
    const categoryLevel = deriveRiskLevel(category.score);
    blocks.push(`| ${CATEGORY_LABELS[key]} | ${String(category.score)} | ${categoryLevel} |`);
  }

  const reasons = assessment.reasons.slice(0, options.maxReasons);
  if (reasons.length > 0) {
    blocks.push("", "### Why this score");
    for (const reason of reasons) {
      const explanation = sanitizeInlineText(reason.explanation);
      const fileSuffix =
        reason.file !== null && reason.file.trim().length > 0
          ? ` (\`${sanitizeInlineText(reason.file)}\`)`
          : "";
      blocks.push(`- **${CATEGORY_LABELS[reason.category]}**: ${explanation}${fileSuffix}`);
    }
  }

  if (options.includeImpacted) {
    const impactSection = renderImpactSection(
      input.impactResult,
      options.maxImpactedFiles,
      options.maxImpactedPerFile,
    );
    if (impactSection !== null) {
      blocks.push("", impactSection);
    }
  }

  if (options.includeCoverageGaps) {
    const gapsSection = renderCoverageGapsSection(input.coverageGaps);
    if (gapsSection !== null) {
      blocks.push("", gapsSection);
    }
  }

  const recommendations = input.assessment.recommendations.slice(0, MAX_RECOMMENDATIONS);
  if (options.includeRecommendations && recommendations.length > 0) {
    blocks.push("", "### Suggested actions");
    for (const rec of recommendations) {
      blocks.push(`- ${sanitizeInlineText(rec)}`);
    }
  }

  blocks.push(
    "",
    `<sub>Commit \`${shortSha}\` · analyzed in ${durationSeconds}s · model \`${model}\` · [View details](${input.dashboardUrl}) · Static analysis is best effort and can miss dynamic imports and runtime coupling. Scores are advisory.</sub>`,
  );

  return sanitizeCommentMarkdown(blocks.join("\n"), {
    allowlistedUrls: [input.dashboardUrl],
  });
}

/**
 * Renders and sanitizes a success PR comment per `docs/CONTENT.md` §1.1,
 * enforcing the 60,000-character cap by trimming lowest-priority sections first.
 */
export function renderSuccessComment(input: RenderSuccessCommentInput): string {
  const maxLength = input.maxLength ?? PR_COMMENT_MAX_LENGTH;

  const attempts: Array<{
    includeImpacted: boolean;
    maxImpactedFiles: number;
    maxImpactedPerFile: number;
    includeCoverageGaps: boolean;
    includeRecommendations: boolean;
    maxReasons: number;
  }> = [
    {
      includeImpacted: true,
      maxImpactedFiles: DEFAULT_MAX_IMPACTED_FILES,
      maxImpactedPerFile: DEFAULT_MAX_IMPACTED_PER_FILE,
      includeCoverageGaps: true,
      includeRecommendations: true,
      maxReasons: MAX_REASONS,
    },
    {
      includeImpacted: true,
      maxImpactedFiles: 5,
      maxImpactedPerFile: 4,
      includeCoverageGaps: true,
      includeRecommendations: true,
      maxReasons: MAX_REASONS,
    },
    {
      includeImpacted: true,
      maxImpactedFiles: 3,
      maxImpactedPerFile: 2,
      includeCoverageGaps: true,
      includeRecommendations: true,
      maxReasons: MAX_REASONS,
    },
    {
      includeImpacted: false,
      maxImpactedFiles: 0,
      maxImpactedPerFile: 0,
      includeCoverageGaps: true,
      includeRecommendations: true,
      maxReasons: MAX_REASONS,
    },
    {
      includeImpacted: false,
      maxImpactedFiles: 0,
      maxImpactedPerFile: 0,
      includeCoverageGaps: false,
      includeRecommendations: true,
      maxReasons: MAX_REASONS,
    },
    {
      includeImpacted: false,
      maxImpactedFiles: 0,
      maxImpactedPerFile: 0,
      includeCoverageGaps: false,
      includeRecommendations: false,
      maxReasons: MAX_REASONS,
    },
    {
      includeImpacted: false,
      maxImpactedFiles: 0,
      maxImpactedPerFile: 0,
      includeCoverageGaps: false,
      includeRecommendations: false,
      maxReasons: 3,
    },
  ];

  for (const opts of attempts) {
    const rendered = renderSuccessBody(input, opts);
    if (rendered.length <= maxLength) {
      return rendered;
    }
  }

  const fallback = renderSuccessBody(input, {
    includeImpacted: false,
    maxImpactedFiles: 0,
    maxImpactedPerFile: 0,
    includeCoverageGaps: false,
    includeRecommendations: false,
    maxReasons: 0,
  });

  return fallback.slice(0, maxLength);
}

/**
 * Renders and sanitizes a notice PR comment (`diff_too_large`, `budget_exceeded`, `failed`)
 * per `docs/CONTENT.md` §1.3.
 */
export function renderNoticeComment(input: RenderNoticeInput): string {
  const shortSha = formatShortSha(input.headSha);

  if (input.kind === "diff_too_large") {
    const limitDesc = sanitizeInlineText(input.limitDescription);
    const docsHref = `${input.docsUrl}#limits`;
    const body = [
      PR_COMMENT_MARKER,
      "## PR risk analysis: not run",
      "",
      `This pull request is larger than the analyzer's limits (${limitDesc}), so no score was produced. Consider splitting it into smaller pull requests for a meaningful review.`,
      "",
      `<sub>Commit \`${shortSha}\` · [Why was this skipped?](${docsHref})</sub>`,
    ].join("\n");

    return sanitizeCommentMarkdown(body, { allowlistedUrls: [docsHref, input.docsUrl] });
  }

  if (input.kind === "budget_exceeded") {
    const resetTimeUtc = sanitizeInlineText(input.resetTimeUtc ?? "00:00");
    const body = [
      PR_COMMENT_MARKER,
      "## PR risk analysis: paused",
      "",
      `This repository reached its daily analysis budget, so this commit was not scored. Analysis resumes automatically after ${resetTimeUtc} UTC.`,
      "",
      `<sub>Commit \`${shortSha}\`</sub>`,
    ].join("\n");

    return sanitizeCommentMarkdown(body);
  }

  const runId = sanitizeInlineText(input.runId);
  const body = [
    PR_COMMENT_MARKER,
    "## PR risk analysis: unavailable",
    "",
    `The analysis could not be completed for this commit. It will be retried automatically on your next push. Reference: \`${runId}\`.`,
    "",
    `<sub>Commit \`${shortSha}\`</sub>`,
  ].join("\n");

  return sanitizeCommentMarkdown(body);
}
