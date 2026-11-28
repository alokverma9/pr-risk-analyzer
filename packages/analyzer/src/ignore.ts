import picomatch from "picomatch";

export const DEFAULT_IGNORE_GLOBS: readonly string[] = [
  // Lockfiles
  "**/package-lock.json",
  "**/pnpm-lock.yaml",
  "**/yarn.lock",
  "**/bun.lockb",
  "**/bun.lock",
  "**/poetry.lock",
  "**/Pipfile.lock",
  "**/uv.lock",
  "**/Cargo.lock",
  "**/Gemfile.lock",
  "**/composer.lock",
  "**/go.sum",
  // Build outputs & caches
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/.next/**",
  "**/coverage/**",
  "**/__pycache__/**",
  // Vendored & dependencies
  "**/vendor/**",
  "**/node_modules/**",
  "**/.venv/**",
  // Generated & minified
  "**/*.min.js",
  "**/*.min.mjs",
  "**/*.min.cjs",
  "**/*.min.css",
  "**/*.map",
  "**/*.generated.*",
  "**/generated/**",
  "**/__generated__/**",
];

const defaultMatcher = picomatch([...DEFAULT_IGNORE_GLOBS], { dot: true });

/**
 * Normalizes a repo-relative path to POSIX forward slashes without leading `./` or `/`.
 */
export function normalizeRepoPath(filePath: string): string {
  return filePath
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "");
}

/**
 * Returns true if the given repo-relative path matches default or extra ignore globs.
 */
export function isIgnoredPath(filePath: string, extraPatterns?: readonly string[]): boolean {
  const normalized = normalizeRepoPath(filePath);
  if (normalized.length === 0) {
    return false;
  }
  if (defaultMatcher(normalized)) {
    return true;
  }
  if (extraPatterns !== undefined && extraPatterns.length > 0) {
    const extraMatcher = picomatch([...extraPatterns], { dot: true });
    return extraMatcher(normalized);
  }
  return false;
}
