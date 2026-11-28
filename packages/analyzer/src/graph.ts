import fs from "node:fs/promises";
import path from "node:path";
import { isIgnoredPath, normalizeRepoPath } from "./ignore.js";
import { extractImports } from "./import-extractor.js";
import {
  buildTsConfigIndex,
  detectPythonRoots,
  resolveImportTargets,
  type TsConfigEntry,
} from "./resolver.js";
import {
  createTreeSitterRegistry,
  getLanguageForFile,
  type TreeSitterRegistry,
} from "./tree-sitter.js";

const DEFAULT_MAX_GRAPH_FILES = 20_000;
const DEFAULT_MAX_FILE_BYTES = 1_048_576;
const DEFAULT_GRAPH_TIME_BUDGET_MS = 15_000;

export interface ModuleGraph {
  nodes: string[];
  forward: Map<string, string[]>;
  reverse: Map<string, string[]>;
  syntaxErrorFiles: string[];
  skippedOversizeFiles: string[];
  truncatedByCap: boolean;
  truncationReason?: "max_files" | "time_budget" | undefined;
}

export interface BuildModuleGraphOptions {
  maxFiles?: number | undefined;
  maxFileBytes?: number | undefined;
  timeBudgetMs?: number | undefined;
  registry?: TreeSitterRegistry | undefined;
  nowMs?: (() => number) | undefined;
  onSyntaxError?: ((filePath: string) => void) | undefined;
}

function isTsConfigFile(repoRelativePath: string): boolean {
  const base = path.posix.basename(repoRelativePath).toLowerCase();
  return base.startsWith("tsconfig") && base.endsWith(".json");
}

async function collectRepoFiles(
  rootDir: string,
  maxFiles: number,
): Promise<{
  sourceFiles: string[];
  tsConfigPaths: string[];
  hitMaxFiles: boolean;
}> {
  const sourceFiles: string[] = [];
  const tsConfigPaths: string[] = [];
  let hitMaxFiles = false;

  const walk = async (currentAbsDir: string, relPrefix: string): Promise<void> => {
    if (hitMaxFiles) {
      return;
    }

    const entries = await fs.readdir(currentAbsDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (sourceFiles.length >= maxFiles) {
        hitMaxFiles = true;
        return;
      }

      const relPath = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
      if (entry.name === ".git" || isIgnoredPath(relPath)) {
        continue;
      }

      const absPath = path.join(currentAbsDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, relPath);
      } else if (entry.isFile()) {
        if (isTsConfigFile(relPath)) {
          tsConfigPaths.push(relPath);
          continue;
        }
        if (getLanguageForFile(relPath) !== null) {
          if (sourceFiles.length >= maxFiles) {
            hitMaxFiles = true;
            return;
          }
          sourceFiles.push(normalizeRepoPath(relPath));
        }
      }
    }
  };

  await walk(rootDir, "");
  sourceFiles.sort((a, b) => a.localeCompare(b));
  tsConfigPaths.sort((a, b) => a.localeCompare(b));

  return { sourceFiles, tsConfigPaths, hitMaxFiles };
}

/**
 * Builds a deterministic forward + reverse import graph from an extracted repository directory.
 * Enforces file-count, per-file byte, and wall-clock time budgets.
 */
export async function buildModuleGraphFromDirectory(
  rootDir: string,
  options?: BuildModuleGraphOptions,
): Promise<ModuleGraph> {
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_GRAPH_FILES;
  const maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const timeBudgetMs = options?.timeBudgetMs ?? DEFAULT_GRAPH_TIME_BUDGET_MS;
  const nowMs = options?.nowMs ?? (() => performance.now());
  const startMs = nowMs();

  const { sourceFiles, tsConfigPaths, hitMaxFiles } = await collectRepoFiles(rootDir, maxFiles);
  const fileSet = new Set<string>(sourceFiles);

  const tsConfigEntries: TsConfigEntry[] = [];
  for (const configPath of tsConfigPaths) {
    try {
      const stat = await fs.stat(path.join(rootDir, configPath));
      if (stat.size <= maxFileBytes) {
        const rawContent = await fs.readFile(path.join(rootDir, configPath), "utf8");
        tsConfigEntries.push({ configPath, rawContent });
      }
    } catch {
      // Ignore unreadable tsconfig files.
    }
  }

  const tsConfigs = buildTsConfigIndex(tsConfigEntries);
  const pythonRoots = detectPythonRoots(fileSet);
  const registry = options?.registry ?? (await createTreeSitterRegistry());

  const forward = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  const forwardSets = new Map<string, Set<string>>();
  const reverseSets = new Map<string, Set<string>>();
  const syntaxErrorFiles: string[] = [];
  const skippedOversizeFiles: string[] = [];

  for (const file of sourceFiles) {
    forwardSets.set(file, new Set());
    reverseSets.set(file, new Set());
  }

  let truncatedByCap = hitMaxFiles;
  let truncationReason: "max_files" | "time_budget" | undefined = hitMaxFiles
    ? "max_files"
    : undefined;

  for (const filePath of sourceFiles) {
    if (nowMs() - startMs > timeBudgetMs) {
      truncatedByCap = true;
      truncationReason = "time_budget";
      break;
    }

    const language = getLanguageForFile(filePath);
    if (language === null) {
      continue;
    }

    const absPath = path.join(rootDir, filePath);
    const stat = await fs.stat(absPath);
    if (stat.size > maxFileBytes) {
      skippedOversizeFiles.push(filePath);
      continue;
    }

    const source = await fs.readFile(absPath, "utf8");
    const extracted = extractImports(registry, language, source);
    if (extracted.hasSyntaxError) {
      syntaxErrorFiles.push(filePath);
      options?.onSyntaxError?.(filePath);
      continue;
    }

    const outSet = forwardSets.get(filePath);
    if (outSet === undefined) {
      continue;
    }

    for (const imp of extracted.imports) {
      const targets = resolveImportTargets(filePath, imp, {
        fileSet,
        tsConfigs,
        pythonRoots,
      });
      for (const target of targets) {
        if (target === filePath) {
          continue;
        }
        outSet.add(target);
        reverseSets.get(target)?.add(filePath);
      }
    }
  }

  for (const file of sourceFiles) {
    const fwd = [...(forwardSets.get(file) ?? [])].sort((a, b) => a.localeCompare(b));
    const rev = [...(reverseSets.get(file) ?? [])].sort((a, b) => a.localeCompare(b));
    forward.set(file, fwd);
    reverse.set(file, rev);
  }

  syntaxErrorFiles.sort((a, b) => a.localeCompare(b));
  skippedOversizeFiles.sort((a, b) => a.localeCompare(b));

  return {
    nodes: sourceFiles,
    forward,
    reverse,
    syntaxErrorFiles,
    skippedOversizeFiles,
    truncatedByCap,
    truncationReason,
  };
}
