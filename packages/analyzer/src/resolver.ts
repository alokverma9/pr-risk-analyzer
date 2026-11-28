import path from "node:path";
import { normalizeRepoPath } from "./ignore.js";
import type { ExtractedImport, JsImport, PythonImport } from "./import-extractor.js";

const PROBE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".d.ts",
] as const;

const JS_TO_TS_EXT_MAP: Record<string, readonly string[]> = {
  ".js": [".ts", ".tsx", ".d.ts"],
  ".jsx": [".tsx", ".ts"],
  ".mjs": [".mts", ".d.mts"],
  ".cjs": [".cts", ".d.cts"],
};

export interface TsConfigEntry {
  /** Repo-relative path to the tsconfig file, e.g. `tsconfig.json` or `apps/api/tsconfig.json`. */
  configPath: string;
  /** Raw JSON/JSONC content of the tsconfig file. */
  rawContent: string;
}

export interface ResolvedTsConfig {
  dir: string;
  configPath: string;
  baseUrlDir?: string | undefined;
  pathsBaseDir: string;
  paths: Record<string, string[]>;
}

/**
 * Linear-time JSONC stripper (removes `//`, `/* ... * /` comments and trailing commas)
 * without regex backtracking (SECURITY P-05).
 */
export function stripJsonCommentsAndTrailingCommas(input: string): string {
  const out: string[] = [];
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out.push(ch ?? "");
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    out.push(ch ?? "");
    i += 1;
  }

  // Remove trailing commas before `}` or `]` outside strings.
  const withoutComments = out.join("");
  const finalOut: string[] = [];
  inString = false;
  escaped = false;

  for (let j = 0; j < withoutComments.length; j++) {
    const ch = withoutComments[j];
    if (inString) {
      finalOut.push(ch ?? "");
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      finalOut.push(ch);
      continue;
    }

    if (ch === ",") {
      let k = j + 1;
      while (
        k < withoutComments.length &&
        (withoutComments[k] === " " ||
          withoutComments[k] === "\t" ||
          withoutComments[k] === "\n" ||
          withoutComments[k] === "\r")
      ) {
        k += 1;
      }
      const nextToken = withoutComments[k];
      if (nextToken === "}" || nextToken === "]") {
        continue;
      }
    }

    finalOut.push(ch ?? "");
  }

  return finalOut.join("");
}

interface RawTsConfig {
  extends?: string | string[] | undefined;
  compilerOptions?:
    | {
        baseUrl?: string | undefined;
        paths?: Record<string, string[]> | undefined;
      }
    | undefined;
}

function parseRawTsConfig(rawContent: string): RawTsConfig | null {
  try {
    const stripped = stripJsonCommentsAndTrailingCommas(rawContent);
    const parsed: unknown = JSON.parse(stripped);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const rawExtends = obj["extends"];
    const ext =
      typeof rawExtends === "string" || Array.isArray(rawExtends)
        ? (rawExtends as string | string[])
        : undefined;
    const rawCompilerOpts = obj["compilerOptions"];
    let compilerOptions: RawTsConfig["compilerOptions"];
    if (
      typeof rawCompilerOpts === "object" &&
      rawCompilerOpts !== null &&
      !Array.isArray(rawCompilerOpts)
    ) {
      const co = rawCompilerOpts as Record<string, unknown>;
      compilerOptions = {
        baseUrl: typeof co["baseUrl"] === "string" ? co["baseUrl"] : undefined,
        paths:
          typeof co["paths"] === "object" && co["paths"] !== null && !Array.isArray(co["paths"])
            ? (co["paths"] as Record<string, string[]>)
            : undefined,
      };
    }
    return { extends: ext, compilerOptions };
  } catch {
    return null;
  }
}

function resolvePosix(baseDir: string, target: string): string {
  const joined = baseDir === "" ? target : path.posix.join(baseDir, target);
  const normalized = path.posix.normalize(joined);
  if (normalized === ".") {
    return "";
  }
  return normalized.replace(/^\.\/+/, "");
}

function isWithinRepo(posixPath: string): boolean {
  return posixPath !== ".." && !posixPath.startsWith("../") && !path.posix.isAbsolute(posixPath);
}

/**
 * Parses `tsconfig*.json` entries and resolves `extends` chains for `baseUrl` and `paths`.
 */
export function buildTsConfigIndex(entries: readonly TsConfigEntry[]): ResolvedTsConfig[] {
  const byPath = new Map<string, { dir: string; raw: RawTsConfig }>();
  for (const entry of entries) {
    const configPath = normalizeRepoPath(entry.configPath);
    const raw = parseRawTsConfig(entry.rawContent);
    if (raw !== null) {
      const dir = path.posix.dirname(configPath);
      byPath.set(configPath, { dir: dir === "." ? "" : dir, raw });
    }
  }

  const resolveChain = (
    configPath: string,
    visited: Set<string>,
  ): {
    baseUrlDir?: string | undefined;
    pathsBaseDir?: string | undefined;
    paths: Record<string, string[]>;
  } => {
    if (visited.has(configPath)) {
      return { paths: {} };
    }
    visited.add(configPath);

    const node = byPath.get(configPath);
    if (node === undefined) {
      return { paths: {} };
    }

    let inheritedBaseUrlDir: string | undefined;
    let inheritedPathsBaseDir: string | undefined;
    let inheritedPaths: Record<string, string[]> = {};

    const extendsList =
      typeof node.raw.extends === "string"
        ? [node.raw.extends]
        : Array.isArray(node.raw.extends)
          ? node.raw.extends
          : [];

    for (const ext of extendsList) {
      if (typeof ext !== "string" || (!ext.startsWith("./") && !ext.startsWith("../"))) {
        continue;
      }
      let targetPath = resolvePosix(node.dir, ext);
      if (!byPath.has(targetPath) && !targetPath.endsWith(".json")) {
        targetPath = `${targetPath}.json`;
      }
      if (byPath.has(targetPath)) {
        const parent = resolveChain(targetPath, visited);
        if (parent.baseUrlDir !== undefined) {
          inheritedBaseUrlDir = parent.baseUrlDir;
        }
        if (parent.pathsBaseDir !== undefined) {
          inheritedPathsBaseDir = parent.pathsBaseDir;
        }
        inheritedPaths = { ...inheritedPaths, ...parent.paths };
      }
    }

    const ownBaseUrl = node.raw.compilerOptions?.baseUrl;
    const baseUrlDir =
      typeof ownBaseUrl === "string" ? resolvePosix(node.dir, ownBaseUrl) : inheritedBaseUrlDir;

    const ownPaths = node.raw.compilerOptions?.paths;
    const paths = ownPaths !== undefined ? { ...inheritedPaths, ...ownPaths } : inheritedPaths;
    const pathsBaseDir =
      baseUrlDir ?? (ownPaths !== undefined ? node.dir : (inheritedPathsBaseDir ?? node.dir));

    return { baseUrlDir, pathsBaseDir, paths };
  };

  const resolved: ResolvedTsConfig[] = [];
  for (const [configPath, node] of byPath.entries()) {
    const chain = resolveChain(configPath, new Set());
    resolved.push({
      dir: node.dir,
      configPath,
      baseUrlDir: chain.baseUrlDir,
      pathsBaseDir: chain.pathsBaseDir ?? node.dir,
      paths: chain.paths,
    });
  }

  // Sort deepest directory first, preferring `tsconfig.json` over `tsconfig.*.json`.
  resolved.sort((a, b) => {
    const depthDiff =
      b.dir.split("/").filter(Boolean).length - a.dir.split("/").filter(Boolean).length;
    if (depthDiff !== 0) {
      return depthDiff;
    }
    const aIsDefault = path.posix.basename(a.configPath) === "tsconfig.json" ? 0 : 1;
    const bIsDefault = path.posix.basename(b.configPath) === "tsconfig.json" ? 0 : 1;
    if (aIsDefault !== bIsDefault) {
      return aIsDefault - bIsDefault;
    }
    return a.configPath.localeCompare(b.configPath);
  });

  return resolved;
}

function findApplicableTsConfig(
  fromFile: string,
  configs: readonly ResolvedTsConfig[],
): ResolvedTsConfig | undefined {
  const fromDir = path.posix.dirname(fromFile);
  const normalizedDir = fromDir === "." ? "" : fromDir;

  for (const cfg of configs) {
    if (cfg.dir === "" || normalizedDir === cfg.dir || normalizedDir.startsWith(`${cfg.dir}/`)) {
      return cfg;
    }
  }
  return undefined;
}

function probeJsCandidate(candidate: string, fileSet: ReadonlySet<string>): string | null {
  if (!isWithinRepo(candidate)) {
    return null;
  }
  if (fileSet.has(candidate)) {
    return candidate;
  }

  // ESM TypeScript imports often use `.js` to refer to `.ts`/`.tsx` sources.
  const ext = path.posix.extname(candidate).toLowerCase();
  const mappedExts = JS_TO_TS_EXT_MAP[ext];
  if (mappedExts !== undefined) {
    const stem = candidate.slice(0, -ext.length);
    for (const mapped of mappedExts) {
      const remapped = `${stem}${mapped}`;
      if (fileSet.has(remapped)) {
        return remapped;
      }
    }
  }

  for (const probeExt of PROBE_EXTENSIONS) {
    const withExt = `${candidate}${probeExt}`;
    if (fileSet.has(withExt)) {
      return withExt;
    }
  }

  for (const probeExt of PROBE_EXTENSIONS) {
    const indexPath = candidate === "" ? `index${probeExt}` : `${candidate}/index${probeExt}`;
    if (fileSet.has(indexPath)) {
      return indexPath;
    }
  }

  return null;
}

function matchTsPaths(specifier: string, cfg: ResolvedTsConfig): string[] {
  const candidates: string[] = [];

  for (const [pattern, targets] of Object.entries(cfg.paths)) {
    if (!Array.isArray(targets)) {
      continue;
    }
    const starIndex = pattern.indexOf("*");
    if (starIndex === -1) {
      if (specifier === pattern) {
        for (const target of targets) {
          candidates.push(resolvePosix(cfg.pathsBaseDir, target));
        }
      }
      continue;
    }

    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      specifier.length >= prefix.length + suffix.length
    ) {
      const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
      for (const target of targets) {
        const replaced = target.replace("*", matched);
        candidates.push(resolvePosix(cfg.pathsBaseDir, replaced));
      }
    }
  }

  return candidates;
}

/**
 * Resolves a TS/JS import specifier to a repo-relative file path, or null if external/unresolved.
 */
export function resolveJsImport(
  fromFile: string,
  imp: JsImport,
  fileSet: ReadonlySet<string>,
  tsConfigs: readonly ResolvedTsConfig[],
): string | null {
  const specifier = imp.specifier.split("?")[0]?.split("#")[0] ?? "";
  if (specifier.length === 0) {
    return null;
  }

  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const fromDir = path.posix.dirname(fromFile);
    const baseDir = fromDir === "." ? "" : fromDir;
    const candidate = resolvePosix(baseDir, specifier);
    return probeJsCandidate(candidate, fileSet);
  }

  const cfg = findApplicableTsConfig(fromFile, tsConfigs);
  if (cfg !== undefined) {
    const pathCandidates = matchTsPaths(specifier, cfg);
    for (const candidate of pathCandidates) {
      const resolved = probeJsCandidate(candidate, fileSet);
      if (resolved !== null) {
        return resolved;
      }
    }

    if (cfg.baseUrlDir !== undefined) {
      const baseCandidate = resolvePosix(cfg.baseUrlDir, specifier);
      const resolved = probeJsCandidate(baseCandidate, fileSet);
      if (resolved !== null) {
        return resolved;
      }
    }
  }

  return null;
}

/**
 * Detects Python package roots from repository file paths.
 * Includes repo root `""`, `"src"` (if Python files exist under it), and parent dirs of top-level `__init__.py` packages.
 */
export function detectPythonRoots(fileSet: ReadonlySet<string>): string[] {
  const roots = new Set<string>([""]);
  const initDirs = new Set<string>();

  for (const filePath of fileSet) {
    if (filePath.startsWith("src/") && (filePath.endsWith(".py") || filePath.endsWith(".pyi"))) {
      roots.add("src");
    }
    if (path.posix.basename(filePath) === "__init__.py") {
      const dir = path.posix.dirname(filePath);
      if (dir !== ".") {
        initDirs.add(dir);
      }
    }
  }

  for (const dir of initDirs) {
    const parent = path.posix.dirname(dir);
    const normalizedParent = parent === "." ? "" : parent;
    if (!initDirs.has(normalizedParent)) {
      roots.add(normalizedParent);
    }
  }

  const ordered = [...roots];
  ordered.sort((a, b) => {
    if (a === "") return -1;
    if (b === "") return 1;
    if (a === "src") return -1;
    if (b === "src") return 1;
    return a.localeCompare(b);
  });
  return ordered;
}

function probePythonModule(moduleDirPath: string, fileSet: ReadonlySet<string>): string | null {
  if (!isWithinRepo(moduleDirPath) || moduleDirPath.length === 0) {
    return null;
  }
  const pyFile = `${moduleDirPath}.py`;
  if (fileSet.has(pyFile)) {
    return pyFile;
  }
  const pyiFile = `${moduleDirPath}.pyi`;
  if (fileSet.has(pyiFile)) {
    return pyiFile;
  }
  const initFile = `${moduleDirPath}/__init__.py`;
  if (fileSet.has(initFile)) {
    return initFile;
  }
  return null;
}

/**
 * Resolves a Python import to zero or more repo-relative file paths.
 */
export function resolvePythonImport(
  fromFile: string,
  imp: PythonImport,
  fileSet: ReadonlySet<string>,
  pythonRoots: readonly string[],
): string[] {
  const resolved = new Set<string>();

  if (imp.relativeLevel > 0) {
    let baseDir = path.posix.dirname(fromFile);
    if (baseDir === ".") {
      baseDir = "";
    }

    for (let step = 1; step < imp.relativeLevel; step++) {
      if (baseDir === "") {
        return [];
      }
      const parent = path.posix.dirname(baseDir);
      baseDir = parent === "." ? "" : parent;
    }

    const moduleRelPath = imp.module.length > 0 ? imp.module.replaceAll(".", "/") : "";
    const targetDir = moduleRelPath.length > 0 ? resolvePosix(baseDir, moduleRelPath) : baseDir;

    if (moduleRelPath.length > 0) {
      const hit = probePythonModule(targetDir, fileSet);
      if (hit !== null) {
        resolved.add(hit);
      }
    } else if (targetDir !== "" && fileSet.has(`${targetDir}/__init__.py`)) {
      resolved.add(`${targetDir}/__init__.py`);
    }

    for (const name of imp.names) {
      if (name === "*") {
        continue;
      }
      const subTarget = targetDir === "" ? name : `${targetDir}/${name}`;
      const hit = probePythonModule(subTarget, fileSet);
      if (hit !== null) {
        resolved.add(hit);
      }
    }

    return [...resolved];
  }

  const modulePath = imp.module.replaceAll(".", "/");
  for (const root of pythonRoots) {
    const candidate = root === "" ? modulePath : `${root}/${modulePath}`;
    const hit = probePythonModule(candidate, fileSet);
    if (hit !== null) {
      resolved.add(hit);
    }

    for (const name of imp.names) {
      if (name === "*") {
        continue;
      }
      const subHit = probePythonModule(`${candidate}/${name}`, fileSet);
      if (subHit !== null) {
        resolved.add(subHit);
      }
    }
  }

  return [...resolved];
}

export interface ResolverContext {
  fileSet: ReadonlySet<string>;
  tsConfigs: readonly ResolvedTsConfig[];
  pythonRoots: readonly string[];
}

/**
 * Resolves any extracted import from `fromFile` to sorted, deduplicated repo-relative paths.
 */
export function resolveImportTargets(
  fromFile: string,
  imp: ExtractedImport,
  ctx: ResolverContext,
): string[] {
  if (imp.kind === "js") {
    const target = resolveJsImport(fromFile, imp, ctx.fileSet, ctx.tsConfigs);
    return target === null ? [] : [target];
  }
  return resolvePythonImport(fromFile, imp, ctx.fileSet, ctx.pythonRoots);
}
