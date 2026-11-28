import path from "node:path";
import type { DiffFile } from "./diff-parser.js";
import type { ModuleGraph } from "./graph.js";
import { normalizeRepoPath } from "./ignore.js";
import { computeDownstreamImpact, isTestFile } from "./impact.js";
import { getLanguageForFile } from "./tree-sitter.js";

export const COVERED_BY_EXISTING_TESTS_NOTE = "covered by existing tests (not re-verified)";

export interface ExistingTestCoverageItem {
  file: string;
  tests: string[];
  note: string;
}

export interface CoverageGapResult {
  gaps: string[];
  coveredByExistingTests: ExistingTestCoverageItem[];
  coveredByChangedTests: string[];
}

export interface DetectCoverageGapsInput {
  changedFiles: readonly DiffFile[];
  graph?: ModuleGraph | undefined;
}

function getFileStem(filePath: string): string {
  const base = path.posix.basename(filePath);
  const withoutExt = base.replace(/\.[^.]+$/, "");
  return withoutExt
    .replace(/\.(test|spec)$/i, "")
    .replace(/^test_/, "")
    .replace(/_test$/i, "")
    .toLowerCase();
}

/**
 * Detects changed supported source files that lack test coverage using both
 * changed test files in the PR and reverse-graph edges from existing tests.
 */
export function detectCoverageGaps(input: DetectCoverageGapsInput): CoverageGapResult {
  const changedTestFiles = new Set<string>();
  const changedSourceFiles: string[] = [];

  for (const file of input.changedFiles) {
    if (file.status === "deleted") {
      continue;
    }
    const normalized = normalizeRepoPath(file.path);
    if (isTestFile(normalized)) {
      changedTestFiles.add(normalized);
      continue;
    }
    if (getLanguageForFile(normalized) !== null) {
      changedSourceFiles.push(normalized);
    }
  }

  const sortedSources = [...new Set(changedSourceFiles)].sort((a, b) => a.localeCompare(b));
  const gaps: string[] = [];
  const coveredByExistingTests: ExistingTestCoverageItem[] = [];
  const coveredByChangedTests: string[] = [];

  if (input.graph === undefined) {
    const changedTestStems = new Set([...changedTestFiles].map(getFileStem));
    for (const sourceFile of sortedSources) {
      if (changedTestFiles.size > 0 && changedTestStems.has(getFileStem(sourceFile))) {
        coveredByChangedTests.push(sourceFile);
      } else {
        gaps.push(sourceFile);
      }
    }
    return { gaps, coveredByExistingTests, coveredByChangedTests };
  }

  for (const sourceFile of sortedSources) {
    const impact = computeDownstreamImpact(input.graph, [sourceFile], {
      maxDepth: 5,
      maxNodes: 500,
    });

    const testImporters = impact.findings.filter((f) => f.isTest).map((f) => f.impactedFile);
    const uniqueTests = [...new Set(testImporters)].sort((a, b) => a.localeCompare(b));

    const coveringChanged = uniqueTests.filter((t) => changedTestFiles.has(t));
    if (coveringChanged.length > 0) {
      coveredByChangedTests.push(sourceFile);
      continue;
    }

    if (uniqueTests.length > 0) {
      coveredByExistingTests.push({
        file: sourceFile,
        tests: uniqueTests,
        note: COVERED_BY_EXISTING_TESTS_NOTE,
      });
      continue;
    }

    gaps.push(sourceFile);
  }

  return {
    gaps,
    coveredByExistingTests,
    coveredByChangedTests,
  };
}
