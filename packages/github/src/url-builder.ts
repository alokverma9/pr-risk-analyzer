import { GITHUB_API_BASE_URL, ValidationError } from "@pra/shared";

const UNSAFE_SEGMENT_PATTERN = /[/\\?#%:\s]|\.\./;
const SAFE_SHA_OR_REF_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Normalizes and validates the fixed GitHub API base URL (SSRF guard G-02).
 * Rejects URLs with credentials, query strings, fragments, or non-HTTP(S) protocols.
 */
export function normalizeGithubBaseUrl(rawBaseUrl: string = GITHUB_API_BASE_URL): string {
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl);
  } catch {
    throw new ValidationError("Invalid GitHub base URL");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ValidationError("GitHub base URL must use http or https");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new ValidationError("GitHub base URL must not contain credentials");
  }

  if (parsed.search !== "" || parsed.hash !== "") {
    throw new ValidationError("GitHub base URL must not contain query or hash");
  }

  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Validates a single GitHub path segment (owner, repo, ref, sha).
 * Rejects full URLs, path traversal, slashes, and query/fragment characters.
 */
export function assertSafeSegment(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || UNSAFE_SEGMENT_PATTERN.test(trimmed)) {
    throw new ValidationError(`Invalid GitHub ${fieldName}`);
  }
  return trimmed;
}

/**
 * Validates a Git ref or commit SHA used in compare/tarball/contents endpoints.
 */
export function assertSafeRef(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("..") ||
    trimmed.includes("://") ||
    !SAFE_SHA_OR_REF_PATTERN.test(trimmed)
  ) {
    throw new ValidationError(`Invalid GitHub ${fieldName}`);
  }
  return trimmed;
}

/**
 * Validates a positive integer identifier (pullNumber, commentId, installationId).
 */
export function assertPositiveInt(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`Invalid GitHub ${fieldName}`);
  }
  return value;
}

/**
 * Validates and encodes a repository-relative file path for the Contents API.
 * Rejects absolute paths, traversal (`..`), backslashes, URLs, and query/hash chars.
 */
export function encodeSafeRepoPath(filePath: string): string {
  if (
    filePath.length === 0 ||
    filePath.startsWith("/") ||
    filePath.includes("\\") ||
    filePath.includes("?") ||
    filePath.includes("#") ||
    filePath.includes("://")
  ) {
    throw new ValidationError("Invalid repository file path");
  }

  const segments = filePath.split("/");
  const encodedSegments: string[] = [];

  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new ValidationError("Invalid repository file path segment");
    }
    encodedSegments.push(encodeURIComponent(segment));
  }

  return encodedSegments.join("/");
}

/**
 * Resolves a relative API path against the fixed base URL and verifies same-origin.
 */
export function buildGithubUrl(baseUrl: string, relativePath: string): string {
  const normalizedBase = normalizeGithubBaseUrl(baseUrl);
  if (!relativePath.startsWith("/") || relativePath.startsWith("//")) {
    throw new ValidationError("GitHub API path must be relative");
  }

  const base = new URL(normalizedBase);
  const resolved = new URL(`${normalizedBase}${relativePath}`);
  if (resolved.origin !== base.origin) {
    throw new ValidationError("Resolved GitHub URL origin mismatch");
  }

  return resolved.toString();
}

export function buildPullRequestPath(owner: string, repo: string, pullNumber: number): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safeNumber = assertPositiveInt(pullNumber, "pullNumber");
  return `/repos/${safeOwner}/${safeRepo}/pulls/${String(safeNumber)}`;
}

export function buildCompareDiffPath(
  owner: string,
  repo: string,
  base: string,
  head: string,
): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safeBase = encodeURIComponent(assertSafeRef(base, "base"));
  const safeHead = encodeURIComponent(assertSafeRef(head, "head"));
  return `/repos/${safeOwner}/${safeRepo}/compare/${safeBase}...${safeHead}`;
}

export function buildPullFilesPath(owner: string, repo: string, pullNumber: number): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safeNumber = assertPositiveInt(pullNumber, "pullNumber");
  return `/repos/${safeOwner}/${safeRepo}/pulls/${String(safeNumber)}/files`;
}

export function buildTarballPath(owner: string, repo: string, ref: string): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safeRef = encodeURIComponent(assertSafeRef(ref, "ref"));
  return `/repos/${safeOwner}/${safeRepo}/tarball/${safeRef}`;
}

export function buildFileContentPath(
  owner: string,
  repo: string,
  path: string,
  ref: string,
): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safePath = encodeSafeRepoPath(path);
  const safeRef = encodeURIComponent(assertSafeRef(ref, "ref"));
  return `/repos/${safeOwner}/${safeRepo}/contents/${safePath}?ref=${safeRef}`;
}

export function buildIssueCommentsPath(owner: string, repo: string, pullNumber: number): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safeNumber = assertPositiveInt(pullNumber, "pullNumber");
  return `/repos/${safeOwner}/${safeRepo}/issues/${String(safeNumber)}/comments`;
}

export function buildIssueCommentPath(owner: string, repo: string, commentId: number): string {
  const safeOwner = encodeURIComponent(assertSafeSegment(owner, "owner"));
  const safeRepo = encodeURIComponent(assertSafeSegment(repo, "repo"));
  const safeId = assertPositiveInt(commentId, "commentId");
  return `/repos/${safeOwner}/${safeRepo}/issues/comments/${String(safeId)}`;
}
