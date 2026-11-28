import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectCoverageGaps } from "./coverage-gaps.js";
import { buildModuleGraphFromDirectory } from "./graph.js";
import { computeDownstreamImpact } from "./impact.js";
import {
  ANALYSIS_SIGNALS_SCHEMA_VERSION,
  analysisSignalsSchema,
  buildAnalysisSignals,
  parseAnalysisSignals,
} from "./signals.js";
import { diffExportedSurfaces } from "./surface-diff.js";
import { extractExportedSurface } from "./surface-extractor.js";
import { createTreeSitterRegistry } from "./tree-sitter.js";

describe("AnalysisSignals schema & builder", () => {
  it("validates a complete signals payload built from fixture repo analysis", async () => {
    const repoDir = path.resolve(import.meta.dirname, "../../../fixtures/repos/ts-sample");
    const graph = await buildModuleGraphFromDirectory(repoDir);
    const registry = await createTreeSitterRegistry();

    const baseSurface = extractExportedSurface(
      registry,
      "typescript",
      `export function greet(name: string): string { return name; }`,
    );
    const headSurface = extractExportedSurface(
      registry,
      "typescript",
      `export function greet(name: string, loud: boolean): string { return name; }`,
    );

    const changedFiles = [
      {
        path: "src/utils/greet.ts",
        status: "modified" as const,
        isBinary: false,
        additions: 1,
        deletions: 1,
        hunks: [],
      },
    ];
    const impactResult = computeDownstreamImpact(graph, ["src/utils/greet.ts"]);
    const breakingChanges = diffExportedSurfaces("src/utils/greet.ts", baseSurface, headSurface);
    const coverageGaps = detectCoverageGaps({ changedFiles, graph });

    const signals = buildAnalysisSignals({
      changedFiles,
      ignoredFileCount: 1,
      impactResult,
      breakingChanges,
      coverageGaps,
      diffOnlyMode: false,
    });

    expect(signals.schemaVersion).toBe(ANALYSIS_SIGNALS_SCHEMA_VERSION);
    expect(analysisSignalsSchema.safeParse(signals).success).toBe(true);
    expect(signals.breakingChanges).toHaveLength(1);
    expect(signals.changedFiles.ignored).toBe(1);
    expect(signals.flags.diffOnlyMode).toBe(false);
  });

  it("rejects invalid signals payloads", () => {
    expect(() => parseAnalysisSignals({ schemaVersion: 2 })).toThrow();
    expect(() => parseAnalysisSignals(null)).toThrow();
  });
});
