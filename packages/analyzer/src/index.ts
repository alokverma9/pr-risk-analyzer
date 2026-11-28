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
  createTreeSitterRegistry,
  getLanguageForFile,
  type SupportedLanguage,
  type TreeSitterRegistry,
} from "./tree-sitter.js";
