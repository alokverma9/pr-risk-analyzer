import { describe, expect, it } from "vitest";
import { COVERED_BY_EXISTING_TESTS_NOTE, detectCoverageGaps } from "./coverage-gaps.js";
import type { DiffFile } from "./diff-parser.js";
import type { ModuleGraph } from "./graph.js";
import { isTestFile } from "./impact.js";

function makeDiffFile(path: string, status: DiffFile["status"] = "modified"): DiffFile {
  return {
    path,
    status,
    isBinary: false,
    additions: 5,
    deletions: 2,
    hunks: [],
  };
}

function makeGraph(edges: Array<[string, string]>): ModuleGraph {
  const forward = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  const nodes = new Set<string>();

  for (const [from, to] of edges) {
    nodes.add(from);
    nodes.add(to);
    const fwd = forward.get(from) ?? [];
    fwd.push(to);
    forward.set(from, fwd);

    const rev = reverse.get(to) ?? [];
    rev.push(from);
    reverse.set(to, rev);
  }

  return {
    nodes: [...nodes].sort(),
    forward,
    reverse,
    syntaxErrorFiles: [],
    skippedOversizeFiles: [],
    truncatedByCap: false,
  };
}

describe("detectCoverageGaps (US-11)", () => {
  it("US-11.3: classifies all required test file naming patterns", () => {
    expect(isTestFile("src/foo.test.ts")).toBe(true);
    expect(isTestFile("src/foo.spec.js")).toBe(true);
    expect(isTestFile("src/__tests__/foo.ts")).toBe(true);
    expect(isTestFile("pkg/test_foo.py")).toBe(true);
    expect(isTestFile("pkg/foo_test.py")).toBe(true);
    expect(isTestFile("tests/helpers.py")).toBe(true);
    expect(isTestFile("src/service.ts")).toBe(false);
    expect(isTestFile("pkg/service.py")).toBe(false);
  });

  it("US-11.1: flags changed source file as a gap when no changed test and no existing test imports it", () => {
    const graph = makeGraph([["src/entry.ts", "src/untested.ts"]]);
    const result = detectCoverageGaps({
      changedFiles: [makeDiffFile("src/untested.ts")],
      graph,
    });

    expect(result.gaps).toEqual(["src/untested.ts"]);
    expect(result.coveredByExistingTests).toEqual([]);
    expect(result.coveredByChangedTests).toEqual([]);
  });

  it("US-11.2: annotates changed source imported by an unchanged existing test as covered (not re-verified)", () => {
    const graph = makeGraph([
      ["src/service.ts", "src/core.ts"],
      ["src/__tests__/service.test.ts", "src/service.ts"],
    ]);

    const result = detectCoverageGaps({
      changedFiles: [makeDiffFile("src/core.ts")],
      graph,
    });

    expect(result.gaps).toEqual([]);
    expect(result.coveredByChangedTests).toEqual([]);
    expect(result.coveredByExistingTests).toEqual([
      {
        file: "src/core.ts",
        tests: ["src/__tests__/service.test.ts"],
        note: COVERED_BY_EXISTING_TESTS_NOTE,
      },
    ]);
  });

  it("marks source file as coveredByChangedTests when a test importing it also changed", () => {
    const graph = makeGraph([
      ["src/a.test.ts", "src/a.ts"],
      ["tests/test_b.py", "pkg/b.py"],
    ]);

    const result = detectCoverageGaps({
      changedFiles: [
        makeDiffFile("src/a.ts"),
        makeDiffFile("src/a.test.ts"),
        makeDiffFile("pkg/b.py"),
        makeDiffFile("src/c.ts"),
      ],
      graph,
    });

    expect(result.coveredByChangedTests).toEqual(["src/a.ts"]);
    expect(result.coveredByExistingTests).toEqual([
      {
        file: "pkg/b.py",
        tests: ["tests/test_b.py"],
        note: COVERED_BY_EXISTING_TESTS_NOTE,
      },
    ]);
    expect(result.gaps).toEqual(["src/c.ts"]);
  });

  it("falls back to filename stem matching in diff-only mode (no graph)", () => {
    const result = detectCoverageGaps({
      changedFiles: [
        makeDiffFile("src/alpha.ts"),
        makeDiffFile("src/alpha.test.ts"),
        makeDiffFile("src/beta.ts"),
      ],
    });

    expect(result.coveredByChangedTests).toEqual(["src/alpha.ts"]);
    expect(result.gaps).toEqual(["src/beta.ts"]);
  });
});
