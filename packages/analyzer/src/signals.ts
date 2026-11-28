import { z } from "zod";
import type { CoverageGapResult } from "./coverage-gaps.js";
import type { DiffFile } from "./diff-parser.js";
import type { ImpactResult } from "./impact.js";
import { isTestFile } from "./impact.js";
import type { BreakingChangeFinding } from "./surface-diff.js";
import { getLanguageForFile } from "./tree-sitter.js";

export const ANALYSIS_SIGNALS_SCHEMA_VERSION = 1 as const;

export const breakingChangeFindingSchema = z.object({
  file: z.string().min(1),
  kind: z.enum(["removed_export", "signature_change", "renamed_export", "type_changed"]),
  symbol: z.string().min(1),
  newSymbol: z.string().min(1).optional(),
  confidence: z.enum(["high", "low"]),
  unverified: z.boolean(),
  detail: z.string().min(1),
});

export const changedFileSignalSchema = z.object({
  path: z.string().min(1),
  status: z.enum(["added", "modified", "deleted", "renamed", "copied"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  isTest: z.boolean(),
  language: z.enum(["javascript", "typescript", "tsx", "python"]).nullable(),
});

export const existingTestCoverageItemSchema = z.object({
  file: z.string().min(1),
  tests: z.array(z.string().min(1)),
  note: z.string().min(1),
});

export const analysisSignalsSchema = z.object({
  schemaVersion: z.literal(ANALYSIS_SIGNALS_SCHEMA_VERSION),
  changedFiles: z.object({
    total: z.number().int().nonnegative(),
    supported: z.number().int().nonnegative(),
    tests: z.number().int().nonnegative(),
    ignored: z.number().int().nonnegative(),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    files: z.array(changedFileSignalSchema),
  }),
  impact: z.object({
    totalImpactedFiles: z.number().int().nonnegative(),
    impactedTestFiles: z.number().int().nonnegative(),
    impactedSourceFiles: z.number().int().nonnegative(),
    maxDepthReached: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  breakingChanges: z.array(breakingChangeFindingSchema),
  coverageGaps: z.object({
    gaps: z.array(z.string()),
    coveredByExistingTests: z.array(existingTestCoverageItemSchema),
    coveredByChangedTests: z.array(z.string()),
  }),
  flags: z.object({
    diffOnlyMode: z.boolean(),
    diffOnlyReason: z.string().optional(),
    impactTruncated: z.boolean(),
    surfaceTruncated: z.boolean(),
    baseFetchFailedFiles: z.number().int().nonnegative(),
  }),
});

export type AnalysisSignals = z.infer<typeof analysisSignalsSchema>;

export interface BuildAnalysisSignalsInput {
  changedFiles: readonly DiffFile[];
  ignoredFileCount?: number | undefined;
  impactResult?: ImpactResult | undefined;
  breakingChanges: readonly BreakingChangeFinding[];
  coverageGaps: CoverageGapResult;
  diffOnlyMode: boolean;
  diffOnlyReason?: string | undefined;
  surfaceTruncated?: boolean | undefined;
  baseFetchFailedFiles?: number | undefined;
}

/**
 * Validates unknown input as a versioned `AnalysisSignals` payload.
 */
export function parseAnalysisSignals(input: unknown): AnalysisSignals {
  return analysisSignalsSchema.parse(input);
}

/**
 * Constructs and zod-validates a versioned `AnalysisSignals` object from
 * diff, impact, breaking-change, and coverage-gap outputs.
 */
export function buildAnalysisSignals(input: BuildAnalysisSignalsInput): AnalysisSignals {
  let supported = 0;
  let tests = 0;
  let additions = 0;
  let deletions = 0;

  const files = input.changedFiles.map((file) => {
    const language = getLanguageForFile(file.path);
    const isTest = isTestFile(file.path);
    if (language !== null) {
      supported += 1;
    }
    if (isTest) {
      tests += 1;
    }
    additions += file.additions;
    deletions += file.deletions;

    return {
      path: file.path,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      isTest,
      language,
    };
  });

  const impactedFilesMap = new Map<string, { isTest: boolean; depth: number }>();
  let maxDepthReached = 0;
  for (const finding of input.impactResult?.findings ?? []) {
    if (finding.depth > maxDepthReached) {
      maxDepthReached = finding.depth;
    }
    const existing = impactedFilesMap.get(finding.impactedFile);
    if (existing === undefined || finding.depth < existing.depth) {
      impactedFilesMap.set(finding.impactedFile, {
        isTest: finding.isTest,
        depth: finding.depth,
      });
    }
  }

  let impactedTestFiles = 0;
  let impactedSourceFiles = 0;
  for (const entry of impactedFilesMap.values()) {
    if (entry.isTest) {
      impactedTestFiles += 1;
    } else {
      impactedSourceFiles += 1;
    }
  }

  const impactTruncated = input.impactResult?.truncated ?? false;

  return parseAnalysisSignals({
    schemaVersion: ANALYSIS_SIGNALS_SCHEMA_VERSION,
    changedFiles: {
      total: input.changedFiles.length,
      supported,
      tests,
      ignored: input.ignoredFileCount ?? 0,
      additions,
      deletions,
      files,
    },
    impact: {
      totalImpactedFiles: impactedFilesMap.size,
      impactedTestFiles,
      impactedSourceFiles,
      maxDepthReached,
      truncated: impactTruncated,
    },
    breakingChanges: input.breakingChanges.map((bc) => ({
      file: bc.file,
      kind: bc.kind,
      symbol: bc.symbol,
      ...(bc.newSymbol !== undefined ? { newSymbol: bc.newSymbol } : {}),
      confidence: bc.confidence,
      unverified: bc.unverified,
      detail: bc.detail,
    })),
    coverageGaps: {
      gaps: [...input.coverageGaps.gaps],
      coveredByExistingTests: input.coverageGaps.coveredByExistingTests.map((item) => ({
        file: item.file,
        tests: [...item.tests],
        note: item.note,
      })),
      coveredByChangedTests: [...input.coverageGaps.coveredByChangedTests],
    },
    flags: {
      diffOnlyMode: input.diffOnlyMode,
      ...(input.diffOnlyReason !== undefined ? { diffOnlyReason: input.diffOnlyReason } : {}),
      impactTruncated,
      surfaceTruncated: input.surfaceTruncated ?? false,
      baseFetchFailedFiles: input.baseFetchFailedFiles ?? 0,
    },
  });
}
