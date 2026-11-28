import path from "node:path";
import type { ModuleGraph } from "./graph.js";
import { normalizeRepoPath } from "./ignore.js";

const DEFAULT_IMPACT_MAX_DEPTH = 3;
const DEFAULT_IMPACT_MAX_NODES = 200;

export interface ImpactFindingItem {
  changedFile: string;
  impactedFile: string;
  depth: number;
  isTest: boolean;
}

export interface ComputeImpactOptions {
  maxDepth?: number | undefined;
  maxNodes?: number | undefined;
}

export interface ImpactResult {
  findings: ImpactFindingItem[];
  impactedFiles: string[];
  truncated: boolean;
}

/**
 * Classifies whether a repo-relative file path is a test file
 * (`*.test.*`, `*.spec.*`, `__tests__/`, `test_*.py`, `*_test.py`, `tests/`).
 */
export function isTestFile(filePath: string): boolean {
  const normalized = normalizeRepoPath(filePath);
  const segments = normalized.split("/");
  const basename = path.posix.basename(normalized);

  if (segments.includes("__tests__") || segments.includes("tests")) {
    return true;
  }

  if (/\.test\.[^.]+$/i.test(basename) || /\.spec\.[^.]+$/i.test(basename)) {
    return true;
  }

  if (/^test_.*\.py$/i.test(basename) || /_test\.py$/i.test(basename)) {
    return true;
  }

  return false;
}

/**
 * Computes downstream impacted modules via cycle-safe, deterministic reverse BFS
 * from `changedFiles` up to `maxDepth` and `maxNodes`.
 */
export function computeDownstreamImpact(
  graph: ModuleGraph,
  changedFiles: readonly string[],
  options?: ComputeImpactOptions,
): ImpactResult {
  const maxDepth = options?.maxDepth ?? DEFAULT_IMPACT_MAX_DEPTH;
  const maxNodes = options?.maxNodes ?? DEFAULT_IMPACT_MAX_NODES;

  const sortedChanged = [...new Set(changedFiles.map(normalizeRepoPath))].sort((a, b) =>
    a.localeCompare(b),
  );

  const findings: ImpactFindingItem[] = [];
  const impactedDepths = new Map<string, number>();
  let truncated = false;

  for (const changedFile of sortedChanged) {
    if (findings.length >= maxNodes) {
      truncated = true;
      break;
    }

    const visited = new Set<string>([changedFile]);
    const queue: Array<{ file: string; depth: number }> = [{ file: changedFile, depth: 0 }];
    let head = 0;

    while (head < queue.length) {
      const current = queue[head];
      head += 1;
      if (current === undefined || current.depth >= maxDepth) {
        continue;
      }

      const importers = graph.reverse.get(current.file) ?? [];
      for (const importer of importers) {
        if (visited.has(importer)) {
          continue;
        }
        visited.add(importer);

        if (findings.length >= maxNodes) {
          truncated = true;
          break;
        }

        const nextDepth = current.depth + 1;
        findings.push({
          changedFile,
          impactedFile: importer,
          depth: nextDepth,
          isTest: isTestFile(importer),
        });

        const existingDepth = impactedDepths.get(importer);
        if (existingDepth === undefined || nextDepth < existingDepth) {
          impactedDepths.set(importer, nextDepth);
        }

        queue.push({ file: importer, depth: nextDepth });
      }

      if (truncated) {
        break;
      }
    }
  }

  const impactedFiles = [...impactedDepths.entries()]
    .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0].localeCompare(b[0])))
    .map(([file]) => file);

  return {
    findings,
    impactedFiles,
    truncated,
  };
}
