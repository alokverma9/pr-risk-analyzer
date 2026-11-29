import { redactSecrets } from "./redactor.js";

export interface EvidenceDiffLine {
  type: "add" | "delete" | "context";
  content: string;
}

export interface EvidenceDiffHunk {
  header: string;
  lines: readonly EvidenceDiffLine[];
}

export interface EvidenceDiffFile {
  path: string;
  status: "added" | "deleted" | "modified" | "renamed" | "copied";
  isBinary: boolean;
  isTest: boolean;
  additions: number;
  deletions: number;
  hunks: readonly EvidenceDiffHunk[];
}

export interface EvidenceBreakingFinding {
  file: string;
  kind: string;
  symbol: string;
  detail: string;
  unverified: boolean;
}

export interface EvidenceSignals {
  changedFilesTotal: number;
  changedFilesSupported: number;
  changedTestFiles: number;
  ignoredFiles: number;
  additions: number;
  deletions: number;
  totalImpactedFiles: number;
  impactedTestFiles: number;
  impactedSourceFiles: number;
  maxDepthReached: number;
  impactTruncated: boolean;
  diffOnlyMode: boolean;
  diffOnlyReason?: string | undefined;
  breakingChanges: readonly EvidenceBreakingFinding[];
  coverageGaps: readonly string[];
  coveredByExistingTests: readonly { file: string; tests: readonly string[]; note: string }[];
  impactedCountByFile?: Readonly<Record<string, number>> | undefined;
}

export interface BuildEvidenceInput {
  repository: string;
  pullNumber: number;
  title: string;
  author: string;
  baseRef: string;
  headRef: string;
  baseSha: string;
  headSha: string;
  files: readonly EvidenceDiffFile[];
  signals: EvidenceSignals;
  maxInputTokens: number;
  maxHunksPerFile?: number | undefined;
  maxCharsPerFile?: number | undefined;
}

export interface RiskEvidence {
  repository: string;
  pullNumber: number;
  title: string;
  author: string;
  baseRef: string;
  headRef: string;
  baseSha: string;
  headSha: string;
  signalsSummary: string;
  diffEvidence: string;
  includedFiles: string[];
  omittedFiles: string[];
  truncated: boolean;
  redactionCount: number;
  estimatedInputTokens: number;
}

const DEFAULT_MAX_HUNKS_PER_FILE = 10;
const DEFAULT_MAX_CHARS_PER_FILE = 10_000;
const CHARS_PER_TOKEN_HEURISTIC = 4;
const PROMPT_OVERHEAD_TOKENS = 900;

/** Heuristic token estimator (~4 chars per token). */
export function estimateTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(text.length / CHARS_PER_TOKEN_HEURISTIC);
}

function formatHunk(hunk: EvidenceDiffHunk): { text: string; redactions: number } {
  let redactions = 0;
  const formattedLines = hunk.lines.map((line) => {
    const prefix = line.type === "add" ? "+" : line.type === "delete" ? "-" : " ";
    const redacted = redactSecrets(line.content);
    redactions += redacted.redactionCount;
    return `${prefix}${redacted.redacted}`;
  });
  return {
    text: [`@@ ${hunk.header}`, ...formattedLines].join("\n"),
    redactions,
  };
}

function formatSignalsSummary(signals: EvidenceSignals): string {
  const lines: string[] = [
    `Changed files: ${String(signals.changedFilesTotal)} total (${String(signals.changedFilesSupported)} supported, ${String(signals.changedTestFiles)} tests, ${String(signals.ignoredFiles)} ignored)`,
    `Diff lines: +${String(signals.additions)} / -${String(signals.deletions)}`,
    `Downstream impact: ${String(signals.totalImpactedFiles)} files (${String(signals.impactedSourceFiles)} source, ${String(signals.impactedTestFiles)} tests, max depth ${String(signals.maxDepthReached)}, impactTruncated=${String(signals.impactTruncated)})`,
    `Diff-only mode: ${String(signals.diffOnlyMode)}${signals.diffOnlyReason !== undefined ? ` (${signals.diffOnlyReason})` : ""}`,
  ];

  if (signals.breakingChanges.length > 0) {
    lines.push("Breaking-change findings:");
    for (const finding of signals.breakingChanges.slice(0, 25)) {
      const unverifiedTag = finding.unverified ? " [unverified]" : "";
      lines.push(
        `- [${finding.kind}${unverifiedTag}] ${finding.file} (${finding.symbol}): ${finding.detail}`,
      );
    }
    if (signals.breakingChanges.length > 25) {
      lines.push(`- ... (${String(signals.breakingChanges.length - 25)} more)`);
    }
  } else {
    lines.push("Breaking-change findings: none");
  }

  if (signals.coverageGaps.length > 0) {
    lines.push(`Coverage gaps (${String(signals.coverageGaps.length)}):`);
    for (const file of signals.coverageGaps.slice(0, 25)) {
      lines.push(`- ${file}`);
    }
    if (signals.coverageGaps.length > 25) {
      lines.push(`- ... (${String(signals.coverageGaps.length - 25)} more)`);
    }
  } else {
    lines.push("Coverage gaps: none");
  }

  if (signals.coveredByExistingTests.length > 0) {
    lines.push(
      `Covered by existing tests (not re-verified): ${signals.coveredByExistingTests
        .slice(0, 15)
        .map((item) => item.file)
        .join(", ")}`,
    );
  }

  return lines.join("\n");
}

function compareFilesByPriority(
  a: EvidenceDiffFile,
  b: EvidenceDiffFile,
  impactCounts: Readonly<Record<string, number>>,
  breakingCounts: ReadonlyMap<string, number>,
): number {
  const impactDiff = (impactCounts[b.path] ?? 0) - (impactCounts[a.path] ?? 0);
  if (impactDiff !== 0) {
    return impactDiff;
  }

  const breakingDiff = (breakingCounts.get(b.path) ?? 0) - (breakingCounts.get(a.path) ?? 0);
  if (breakingDiff !== 0) {
    return breakingDiff;
  }

  if (a.isTest !== b.isTest) {
    return a.isTest ? 1 : -1;
  }

  const sizeDiff = b.additions + b.deletions - (a.additions + a.deletions);
  if (sizeDiff !== 0) {
    return sizeDiff;
  }

  return a.path.localeCompare(b.path);
}

/**
 * Builds a deterministic, secret-redacted, token-budgeted evidence package
 * prioritized by impact breadth, breaking findings, non-test status, and size.
 */
export function buildRiskEvidence(input: BuildEvidenceInput): RiskEvidence {
  const maxHunksPerFile = input.maxHunksPerFile ?? DEFAULT_MAX_HUNKS_PER_FILE;
  const maxCharsPerFile = input.maxCharsPerFile ?? DEFAULT_MAX_CHARS_PER_FILE;

  const redactedTitle = redactSecrets(input.title);
  let redactionCount = redactedTitle.redactionCount;

  const rawSignalsSummary = formatSignalsSummary(input.signals);
  const redactedSignals = redactSecrets(rawSignalsSummary);
  redactionCount += redactedSignals.redactionCount;

  const breakingCounts = new Map<string, number>();
  for (const finding of input.signals.breakingChanges) {
    breakingCounts.set(finding.file, (breakingCounts.get(finding.file) ?? 0) + 1);
  }

  const impactCounts = input.signals.impactedCountByFile ?? {};
  const sortedFiles = [...input.files].sort((a, b) =>
    compareFilesByPriority(a, b, impactCounts, breakingCounts),
  );

  const overheadTokens =
    PROMPT_OVERHEAD_TOKENS +
    estimateTokens(redactedTitle.redacted) +
    estimateTokens(redactedSignals.redacted);

  const availableDiffTokens = Math.max(256, input.maxInputTokens - overheadTokens);
  let remainingDiffChars = availableDiffTokens * CHARS_PER_TOKEN_HEURISTIC;

  const fileBlocks: string[] = [];
  const includedFiles: string[] = [];
  const omittedFiles: string[] = [];
  let truncated = false;

  for (const file of sortedFiles) {
    const impactedCount = impactCounts[file.path] ?? 0;
    const breakingCount = breakingCounts.get(file.path) ?? 0;
    const header = `--- FILE: ${file.path} (status=${file.status}, +${String(file.additions)}/-${String(file.deletions)}, impact=${String(impactedCount)}, breaking=${String(breakingCount)}, isTest=${String(file.isTest)}) ---`;

    if (file.isBinary) {
      const binaryBlock = `${header}\n[binary file omitted]`;
      if (binaryBlock.length <= remainingDiffChars) {
        fileBlocks.push(binaryBlock);
        includedFiles.push(file.path);
        remainingDiffChars -= binaryBlock.length + 2;
      } else {
        omittedFiles.push(file.path);
        truncated = true;
      }
      continue;
    }

    const hunkParts: string[] = [];
    let fileChars = header.length;
    let fileTruncated = false;

    for (const [index, hunk] of file.hunks.entries()) {
      if (index >= maxHunksPerFile) {
        fileTruncated = true;
        break;
      }
      const formatted = formatHunk(hunk);
      redactionCount += formatted.redactions;

      const candidateLength = fileChars + 1 + formatted.text.length;
      if (candidateLength > maxCharsPerFile || candidateLength > remainingDiffChars) {
        fileTruncated = true;
        break;
      }

      hunkParts.push(formatted.text);
      fileChars = candidateLength;
    }

    if (hunkParts.length === 0 && file.hunks.length > 0) {
      omittedFiles.push(file.path);
      truncated = true;
      continue;
    }

    if (fileTruncated) {
      truncated = true;
      hunkParts.push("[... hunks truncated due to budget ...]");
    }

    const block = [header, ...hunkParts].join("\n");
    if (block.length > remainingDiffChars && fileBlocks.length > 0) {
      omittedFiles.push(file.path);
      truncated = true;
      continue;
    }

    fileBlocks.push(block);
    includedFiles.push(file.path);
    remainingDiffChars = Math.max(0, remainingDiffChars - (block.length + 2));
  }

  if (omittedFiles.length > 0) {
    fileBlocks.push(
      `[Omitted ${String(omittedFiles.length)} lower-priority file(s) due to token budget: ${omittedFiles.slice(0, 20).join(", ")}${omittedFiles.length > 20 ? ", ..." : ""}]`,
    );
  }

  const diffEvidence = fileBlocks.length > 0 ? fileBlocks.join("\n\n") : "[no diff hunks]";
  const estimatedInputTokens = overheadTokens + estimateTokens(diffEvidence);

  return {
    repository: input.repository,
    pullNumber: input.pullNumber,
    title: redactedTitle.redacted,
    author: input.author,
    baseRef: input.baseRef,
    headRef: input.headRef,
    baseSha: input.baseSha,
    headSha: input.headSha,
    signalsSummary: redactedSignals.redacted,
    diffEvidence,
    includedFiles,
    omittedFiles,
    truncated,
    redactionCount,
    estimatedInputTokens,
  };
}
