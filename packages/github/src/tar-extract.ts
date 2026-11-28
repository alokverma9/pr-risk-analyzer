import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import {
  AppError,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_GRAPH_FILES,
  DEFAULT_MAX_TARBALL_MB,
  ERROR_CODES,
  TAR_TEMP_DIR_PREFIX,
} from "@pra/shared";
import { entries } from "tar";

const ALLOWLISTED_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".pyi",
]);

const ALLOWLISTED_CONFIG_BASENAMES = new Set(["package.json", "pyproject.toml"]);

const SKIPPED_DIRECTORY_SEGMENTS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  "coverage",
  "vendor",
  "__pycache__",
  ".venv",
]);

export class TarSecurityError extends AppError {
  constructor(message: string) {
    super({
      message,
      code: ERROR_CODES.UNRECOVERABLE_JOB,
      httpStatus: 422,
      retryable: false,
      title: "Tarball Security Violation",
    });
    this.name = "TarSecurityError";
  }
}

export class TarLimitExceededError extends AppError {
  constructor(message: string) {
    super({
      message,
      code: ERROR_CODES.UNRECOVERABLE_JOB,
      httpStatus: 422,
      retryable: false,
      title: "Tarball Limit Exceeded",
    });
    this.name = "TarLimitExceededError";
  }
}

export interface ExtractTarballOptions {
  maxTotalBytes?: number | undefined;
  maxFiles?: number | undefined;
  maxFileBytes?: number | undefined;
  stripComponents?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface ExtractTarballResult {
  rootDir: string;
  extractedFiles: string[];
  skippedOversizeFiles: string[];
  blockedUnsafeEntries: number;
  totalExtractedBytes: number;
}

function isAllowlistedRepoFile(repoRelativePath: string): boolean {
  const segments = repoRelativePath.split("/");
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (seg !== undefined && SKIPPED_DIRECTORY_SEGMENTS.has(seg)) {
      return false;
    }
  }

  const basename = path.posix.basename(repoRelativePath);
  const lowerBasename = basename.toLowerCase();
  if (ALLOWLISTED_CONFIG_BASENAMES.has(lowerBasename)) {
    return true;
  }
  if (lowerBasename.startsWith("tsconfig") && lowerBasename.endsWith(".json")) {
    return true;
  }

  const ext = path.posix.extname(lowerBasename);
  return ALLOWLISTED_SOURCE_EXTENSIONS.has(ext);
}

function validateAndStripTarPath(rawEntryPath: string, stripComponents: number): string | null {
  const posixPath = rawEntryPath.replaceAll("\\", "/");
  if (posixPath.startsWith("/") || /^[A-Za-z]:\//.test(posixPath)) {
    throw new TarSecurityError(`Tar entry contains absolute path: ${rawEntryPath}`);
  }

  const rawSegments = posixPath.split("/").filter((s) => s.length > 0 && s !== ".");
  for (const seg of rawSegments) {
    if (seg === "..") {
      throw new TarSecurityError(`Tar entry contains path traversal: ${rawEntryPath}`);
    }
  }

  const stripped = rawSegments.slice(stripComponents);
  if (stripped.length === 0) {
    return null;
  }
  return stripped.join("/");
}

/**
 * Creates a temporary directory with `0o700` permissions (SECURITY P-04).
 */
export async function createSecureTempDir(prefix = TAR_TEMP_DIR_PREFIX): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.chmod(dir, 0o700);
  return dir;
}

/**
 * Removes stale temporary directories left behind by crashed worker processes.
 */
export async function cleanupStaleTempDirs(
  prefix = TAR_TEMP_DIR_PREFIX,
  maxAgeMs = 0,
  baseTmpDir = os.tmpdir(),
): Promise<number> {
  let removed = 0;
  const dirEntries = await fs.readdir(baseTmpDir, { withFileTypes: true });
  const now = Date.now();

  for (const entry of dirEntries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) {
      continue;
    }
    const fullPath = path.join(baseTmpDir, entry.name);
    try {
      if (maxAgeMs > 0) {
        const stat = await fs.stat(fullPath);
        if (now - stat.mtimeMs < maxAgeMs) {
          continue;
        }
      }
      await fs.rm(fullPath, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Best-effort cleanup at boot; ignore concurrent removal.
    }
  }

  return removed;
}

/**
 * Safely extracts an allowlisted subset of a `.tar.gz` repository stream into `destDir`.
 * Enforces path traversal checks, blocks symlinks/hardlinks/devices, and aborts on byte/file caps.
 */
export async function extractTarballToDir(
  tarGzStream: Readable,
  destDir: string,
  options?: ExtractTarballOptions,
): Promise<ExtractTarballResult> {
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_TARBALL_MB * 1024 * 1024;
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_GRAPH_FILES;
  const maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const stripComponents = options?.stripComponents ?? 1;

  const resolvedDestDir = path.resolve(destDir);
  const extractedFiles: string[] = [];
  const skippedOversizeFiles: string[] = [];
  let blockedUnsafeEntries = 0;
  let totalExtractedBytes = 0;

  const webStream = Readable.toWeb(tarGzStream) as ReadableStream<Uint8Array>;

  try {
    for await (const entry of entries(webStream)) {
      if (options?.signal?.aborted) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error("Tarball extraction aborted");
      }

      if (entry.type === "Directory") {
        continue;
      }

      if (entry.type !== "File" && entry.type !== "ContiguousFile") {
        blockedUnsafeEntries += 1;
        continue;
      }

      const relativePath = validateAndStripTarPath(entry.path, stripComponents);
      if (relativePath === null || !isAllowlistedRepoFile(relativePath)) {
        continue;
      }

      if (extractedFiles.length >= maxFiles) {
        throw new TarLimitExceededError(
          `Tarball exceeds maximum allowed file count (${String(maxFiles)})`,
        );
      }

      const targetPath = path.resolve(resolvedDestDir, relativePath);
      if (!targetPath.startsWith(`${resolvedDestDir}${path.sep}`)) {
        throw new TarSecurityError(`Resolved path escapes temp root: ${relativePath}`);
      }

      if (entry.size > maxFileBytes) {
        skippedOversizeFiles.push(relativePath);
        continue;
      }

      const chunks: Buffer[] = [];
      let entryBytes = 0;
      let skippedHugeEntry = false;

      const reader = entry.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }

          entryBytes += value.byteLength;
          totalExtractedBytes += value.byteLength;

          if (totalExtractedBytes > maxTotalBytes) {
            throw new TarLimitExceededError(
              `Extracted tarball bytes exceed cap of ${String(maxTotalBytes)} bytes`,
            );
          }

          if (entryBytes > maxFileBytes) {
            skippedHugeEntry = true;
            chunks.length = 0;
            skippedOversizeFiles.push(relativePath);
            await reader.cancel();
            break;
          }

          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
      } finally {
        reader.releaseLock();
      }

      if (!skippedHugeEntry) {
        await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
        await fs.writeFile(targetPath, Buffer.concat(chunks), { mode: 0o600 });
        extractedFiles.push(relativePath);
      }
    }
  } finally {
    tarGzStream.destroy();
  }

  return {
    rootDir: resolvedDestDir,
    extractedFiles,
    skippedOversizeFiles,
    blockedUnsafeEntries,
    totalExtractedBytes,
  };
}

/**
 * Extracts a tarball into a secure temp directory, runs `fn`, and guarantees cleanup in `finally`.
 */
export async function withExtractedTarball<T>(
  tarGzStream: Readable,
  fn: (extracted: ExtractTarballResult) => Promise<T>,
  options?: ExtractTarballOptions,
): Promise<T> {
  const tempDir = await createSecureTempDir();
  try {
    const result = await extractTarballToDir(tarGzStream, tempDir, options);
    return await fn(result);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}
