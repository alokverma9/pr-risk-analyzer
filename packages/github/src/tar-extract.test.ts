import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { Header } from "tar";
import { describe, expect, it } from "vitest";
import {
  cleanupStaleTempDirs,
  createSecureTempDir,
  TarLimitExceededError,
  TarSecurityError,
  withExtractedTarball,
} from "./tar-extract.js";

interface SyntheticTarEntry {
  path: string;
  type?: "File" | "SymbolicLink" | "Link" | "Directory" | "FIFO";
  content?: string;
  linkname?: string;
}

function buildTarGzBuffer(entries: readonly SyntheticTarEntry[]): Buffer {
  const chunks: Buffer[] = [];

  for (const entry of entries) {
    const type = entry.type ?? "File";
    const body = Buffer.from(entry.content ?? "", "utf8");
    const header = new Header({
      path: entry.path,
      type,
      size: type === "File" ? body.length : 0,
      ...(entry.linkname !== undefined ? { linkname: entry.linkname } : {}),
      mode: 0o644,
    });
    header.encode();
    if (header.block !== undefined) {
      chunks.push(Buffer.from(header.block));
    }
    if (type === "File" && body.length > 0) {
      chunks.push(body);
      const remainder = body.length % 512;
      if (remainder !== 0) {
        chunks.push(Buffer.alloc(512 - remainder));
      }
    }
  }

  // Two 512-byte zero blocks terminate a tar archive.
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks));
}

describe("safe tarball extraction", () => {
  it("extracts allowlisted source and config files, strips top dir, and cleans up temp dir", async () => {
    const tarGz = buildTarGzBuffer([
      { path: "owner-repo-abc123/src/index.ts", content: 'import "./a";\n' },
      { path: "owner-repo-abc123/tsconfig.json", content: "{}" },
      { path: "owner-repo-abc123/README.md", content: "# ignored" },
      { path: "owner-repo-abc123/node_modules/pkg/index.js", content: "ignored" },
      { path: "owner-repo-abc123/evil-link", type: "SymbolicLink", linkname: "/etc/passwd" },
      { path: "owner-repo-abc123/hard-link", type: "Link", linkname: "src/index.ts" },
      { path: "owner-repo-abc123/pipe", type: "FIFO" },
    ]);

    let capturedDir = "";
    await withExtractedTarball(Readable.from([tarGz]), async (result) => {
      capturedDir = result.rootDir;
      const stat = await fs.stat(capturedDir);
      expect(stat.mode & 0o777).toBe(0o700);
      expect(result.extractedFiles.sort()).toEqual(["src/index.ts", "tsconfig.json"]);
      expect(result.blockedUnsafeEntries).toBeGreaterThanOrEqual(1);
      await expect(fs.lstat(path.join(capturedDir, "evil-link"))).rejects.toThrow();
      await expect(fs.lstat(path.join(capturedDir, "hard-link"))).rejects.toThrow();
      await expect(fs.lstat(path.join(capturedDir, "pipe"))).rejects.toThrow();

      const content = await fs.readFile(path.join(capturedDir, "src/index.ts"), "utf8");
      expect(content).toBe('import "./a";\n');
    });

    await expect(fs.stat(capturedDir)).rejects.toThrow();
  });

  it("blocks path traversal and absolute paths and still removes temp dir", async () => {
    const traversalTarGz = buildTarGzBuffer([{ path: "top/../../outside.ts", content: "evil" }]);

    let tempRoot = "";
    await expect(
      withExtractedTarball(Readable.from([traversalTarGz]), (result) => {
        tempRoot = result.rootDir;
        return Promise.resolve();
      }),
    ).rejects.toThrow(TarSecurityError);

    if (tempRoot !== "") {
      await expect(fs.stat(tempRoot)).rejects.toThrow();
    }

    const absTarGz = buildTarGzBuffer([{ path: "/etc/passwd.ts", content: "evil" }]);
    await expect(
      withExtractedTarball(Readable.from([absTarGz]), () => Promise.resolve()),
    ).rejects.toThrow(TarSecurityError);
  });

  it("aborts decompression bombs exceeding byte cap and cleans up", async () => {
    const bombTarGz = buildTarGzBuffer([
      { path: "top/src/a.ts", content: "a".repeat(2048) },
      { path: "top/src/b.ts", content: "b".repeat(2048) },
    ]);

    await expect(
      withExtractedTarball(Readable.from([bombTarGz]), () => Promise.resolve(), {
        maxTotalBytes: 3000,
      }),
    ).rejects.toThrow(TarLimitExceededError);
  });

  it("aborts when extracted file count exceeds cap", async () => {
    const manyFilesTarGz = buildTarGzBuffer([
      { path: "top/src/a.ts", content: "1" },
      { path: "top/src/b.ts", content: "2" },
      { path: "top/src/c.ts", content: "3" },
    ]);

    await expect(
      withExtractedTarball(Readable.from([manyFilesTarGz]), () => Promise.resolve(), {
        maxFiles: 2,
      }),
    ).rejects.toThrow(TarLimitExceededError);
  });

  it("skips huge individual files without aborting", async () => {
    const hugeFileTarGz = buildTarGzBuffer([
      { path: "top/src/huge.ts", content: "x".repeat(5000) },
      { path: "top/src/small.ts", content: "export const ok = true;" },
    ]);

    await withExtractedTarball(
      Readable.from([hugeFileTarGz]),
      (result) => {
        expect(result.extractedFiles).toEqual(["src/small.ts"]);
        expect(result.skippedOversizeFiles).toEqual(["src/huge.ts"]);
        return Promise.resolve();
      },
      { maxFileBytes: 1024 },
    );
  });

  it("cleans up stale temp directories at boot", async () => {
    const testPrefix = "pra-test-stale-";
    const staleDir = await createSecureTempDir(testPrefix);
    const removed = await cleanupStaleTempDirs(testPrefix, 0, os.tmpdir());
    expect(removed).toBeGreaterThanOrEqual(1);
    await expect(fs.stat(staleDir)).rejects.toThrow();
  });
});
