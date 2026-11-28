import { isIgnoredPath, normalizeRepoPath } from "./ignore.js";

export type DiffFileStatus = "added" | "deleted" | "modified" | "renamed" | "copied";

export interface DiffLine {
  type: "add" | "delete" | "context";
  content: string;
  oldLineNumber?: number | undefined;
  newLineNumber?: number | undefined;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string | undefined;
  status: DiffFileStatus;
  isBinary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface ParsedDiff {
  files: DiffFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface FilteredDiffResult {
  included: DiffFile[];
  ignoredPaths: string[];
}

const DIFF_GIT_PREFIX = "diff --git ";
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    const inner = trimmed.slice(1, -1);
    return inner
      .replaceAll('\\"', '"')
      .replaceAll("\\\\", "\\")
      .replaceAll("\\t", "\t")
      .replaceAll("\\n", "\n");
  }
  return trimmed;
}

function stripDiffPrefix(rawPath: string): string {
  const unquoted = unquoteGitPath(rawPath);
  if (unquoted === "/dev/null") {
    return unquoted;
  }
  if (unquoted.startsWith("a/") || unquoted.startsWith("b/")) {
    return normalizeRepoPath(unquoted.slice(2));
  }
  return normalizeRepoPath(unquoted);
}

function parseDiffGitHeader(line: string): { oldPath: string; newPath: string } | null {
  if (!line.startsWith(DIFF_GIT_PREFIX)) {
    return null;
  }
  const rest = line.slice(DIFF_GIT_PREFIX.length);

  // Handle quoted or unquoted `a/... b/...`
  if (rest.startsWith('"')) {
    const firstEnd = rest.indexOf('" ', 1);
    if (firstEnd !== -1) {
      const first = rest.slice(0, firstEnd + 1);
      const second = rest.slice(firstEnd + 2);
      return {
        oldPath: stripDiffPrefix(first),
        newPath: stripDiffPrefix(second),
      };
    }
  }

  const bMarker = rest.indexOf(" b/");
  if (bMarker !== -1) {
    const first = rest.slice(0, bMarker);
    const second = rest.slice(bMarker + 1);
    return {
      oldPath: stripDiffPrefix(first),
      newPath: stripDiffPrefix(second),
    };
  }

  const parts = rest.split(" ");
  if (parts.length >= 2 && parts[0] !== undefined && parts[1] !== undefined) {
    return {
      oldPath: stripDiffPrefix(parts[0]),
      newPath: stripDiffPrefix(parts[1]),
    };
  }

  return null;
}

/**
 * Parses a git unified diff string into structured file entries and hunks.
 */
export function parseUnifiedDiff(diffText: string): ParsedDiff {
  if (diffText.trim().length === 0) {
    return { files: [], totalAdditions: 0, totalDeletions: 0 };
  }

  const lines = diffText.split(/\r?\n/);
  const files: DiffFile[] = [];

  let currentFile: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let sawNewFileMode = false;
  let sawDeletedFileMode = false;

  const flushFile = (): void => {
    if (currentFile === null) {
      return;
    }
    if (sawNewFileMode && currentFile.status === "modified") {
      currentFile.status = "added";
    } else if (sawDeletedFileMode && currentFile.status === "modified") {
      currentFile.status = "deleted";
    }
    files.push(currentFile);
    currentFile = null;
    currentHunk = null;
    sawNewFileMode = false;
    sawDeletedFileMode = false;
  };

  for (const line of lines) {
    if (line.startsWith(DIFF_GIT_PREFIX)) {
      flushFile();
      const header = parseDiffGitHeader(line);
      const newPath = header?.newPath ?? "";
      const oldPath = header?.oldPath ?? "";
      currentFile = {
        path: newPath,
        oldPath: oldPath !== newPath ? oldPath : undefined,
        status: "modified",
        isBinary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      continue;
    }

    if (currentFile === null) {
      continue;
    }

    if (currentHunk === null) {
      if (line.startsWith("new file mode ")) {
        sawNewFileMode = true;
        currentFile.status = "added";
        continue;
      }
      if (line.startsWith("deleted file mode ")) {
        sawDeletedFileMode = true;
        currentFile.status = "deleted";
        continue;
      }
      if (line.startsWith("rename from ")) {
        currentFile.status = "renamed";
        currentFile.oldPath = normalizeRepoPath(unquoteGitPath(line.slice("rename from ".length)));
        continue;
      }
      if (line.startsWith("rename to ")) {
        currentFile.status = "renamed";
        currentFile.path = normalizeRepoPath(unquoteGitPath(line.slice("rename to ".length)));
        continue;
      }
      if (line.startsWith("copy from ")) {
        currentFile.status = "copied";
        currentFile.oldPath = normalizeRepoPath(unquoteGitPath(line.slice("copy from ".length)));
        continue;
      }
      if (line.startsWith("copy to ")) {
        currentFile.status = "copied";
        currentFile.path = normalizeRepoPath(unquoteGitPath(line.slice("copy to ".length)));
        continue;
      }
      if (line.startsWith("--- ")) {
        const oldTarget = stripDiffPrefix(line.slice(4));
        if (oldTarget === "/dev/null") {
          currentFile.status = "added";
          currentFile.oldPath = undefined;
        } else if (oldTarget.length > 0 && currentFile.oldPath === undefined) {
          currentFile.oldPath = oldTarget;
        }
        continue;
      }
      if (line.startsWith("+++ ")) {
        const newTarget = stripDiffPrefix(line.slice(4));
        if (newTarget === "/dev/null") {
          currentFile.status = "deleted";
          if (currentFile.oldPath !== undefined && currentFile.path.length === 0) {
            currentFile.path = currentFile.oldPath;
          }
        } else if (newTarget.length > 0) {
          currentFile.path = newTarget;
          if (currentFile.oldPath === currentFile.path) {
            currentFile.oldPath = undefined;
          }
        }
        continue;
      }
      if (
        (line.startsWith("Binary files ") && line.endsWith(" differ")) ||
        line === "GIT binary patch"
      ) {
        currentFile.isBinary = true;
        continue;
      }
    }

    if (line.startsWith("@@ ")) {
      const match = HUNK_HEADER_RE.exec(line);
      if (match !== null) {
        const oldStart = Number.parseInt(match[1] ?? "0", 10);
        const oldLines = Number.parseInt(match[2] ?? "1", 10);
        const newStart = Number.parseInt(match[3] ?? "0", 10);
        const newLines = Number.parseInt(match[4] ?? "1", 10);
        const header = (match[5] ?? "").trim();

        currentHunk = {
          oldStart,
          oldLines,
          newStart,
          newLines,
          header,
          lines: [],
        };
        currentFile.hunks.push(currentHunk);
        oldLine = oldStart;
        newLine = newStart;
        continue;
      }
    }

    if (currentHunk !== null) {
      if (line.startsWith("+")) {
        currentFile.additions += 1;
        currentHunk.lines.push({
          type: "add",
          content: line.slice(1),
          newLineNumber: newLine,
        });
        newLine += 1;
      } else if (line.startsWith("-")) {
        currentFile.deletions += 1;
        currentHunk.lines.push({
          type: "delete",
          content: line.slice(1),
          oldLineNumber: oldLine,
        });
        oldLine += 1;
      } else if (line.startsWith(" ")) {
        currentHunk.lines.push({
          type: "context",
          content: line.slice(1),
          oldLineNumber: oldLine,
          newLineNumber: newLine,
        });
        oldLine += 1;
        newLine += 1;
      } else if (line === "\\ No newline at end of file") {
        continue;
      } else {
        // End of hunk if an unexpected non-hunk line appears
        currentHunk = null;
      }
    }
  }

  flushFile();

  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const file of files) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
  }

  return { files, totalAdditions, totalDeletions };
}

/**
 * Filters out ignored paths (lockfiles, build artifacts, vendored, generated, minified) from parsed diff files.
 */
export function filterIgnoredDiffFiles(
  files: readonly DiffFile[],
  extraPatterns?: readonly string[],
): FilteredDiffResult {
  const included: DiffFile[] = [];
  const ignoredPaths: string[] = [];

  for (const file of files) {
    if (isIgnoredPath(file.path, extraPatterns)) {
      ignoredPaths.push(file.path);
    } else {
      included.push(file);
    }
  }

  return { included, ignoredPaths };
}
