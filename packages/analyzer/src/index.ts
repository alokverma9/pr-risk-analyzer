export {
  type DiffFile,
  type DiffFileStatus,
  type DiffHunk,
  type DiffLine,
  filterIgnoredDiffFiles,
  type FilteredDiffResult,
  type ParsedDiff,
  parseUnifiedDiff,
} from "./diff-parser.js";
export {
  buildModuleGraphFromDirectory,
  type BuildModuleGraphOptions,
  type ModuleGraph,
} from "./graph.js";
export {
  computeDownstreamImpact,
  type ComputeImpactOptions,
  type ImpactFindingItem,
  type ImpactResult,
  isTestFile,
} from "./impact.js";
export {
  type ExtractedImport,
  extractImports,
  type ExtractImportsResult,
  type JsImport,
  type PythonImport,
} from "./import-extractor.js";
export { DEFAULT_IGNORE_GLOBS, isIgnoredPath, normalizeRepoPath } from "./ignore.js";
export {
  buildTsConfigIndex,
  detectPythonRoots,
  type ResolvedTsConfig,
  resolveImportTargets,
  resolveJsImport,
  resolvePythonImport,
  type ResolverContext,
  stripJsonCommentsAndTrailingCommas,
  type TsConfigEntry,
} from "./resolver.js";
export {
  buildAnalysisSignals,
  parseAnalysisSignals,
  analysisSignalsSchema,
  breakingChangeFindingSchema,
  ANALYSIS_SIGNALS_SCHEMA_VERSION,
  type AnalysisSignals,
  type BuildAnalysisSignalsInput,
} from "./signals.js";
export {
  COVERED_BY_EXISTING_TESTS_NOTE,
  detectCoverageGaps,
  type CoverageGapResult,
  type DetectCoverageGapsInput,
  type ExistingTestCoverageItem,
} from "./coverage-gaps.js";
export {
  diffExportedSurfaces,
  type BreakingChangeFinding,
  type BreakingChangeKind,
} from "./surface-diff.js";
export {
  extractExportedSurface,
  type ExportedSurface,
  type ExportedSymbol,
  type ExportedSymbolKind,
  type FunctionOverload,
  type SurfaceParam,
} from "./surface-extractor.js";
export {
  createTreeSitterRegistry,
  getLanguageForFile,
  type SupportedLanguage,
  type TreeSitterRegistry,
} from "./tree-sitter.js";
