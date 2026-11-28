import { describe, expect, it } from "vitest";
import { filterIgnoredDiffFiles, isIgnoredPath, parseUnifiedDiff } from "./index.js";

describe("parseUnifiedDiff", () => {
  it("returns empty result for empty input", () => {
    expect(parseUnifiedDiff("")).toEqual({
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
    });
  });

  it("parses modified, added, deleted, renamed, and binary files", () => {
    const diff = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -10,3 +10,4 @@ export function run() {",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      "\\ No newline at end of file",
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "index 0000000..3333333",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const x = 1;",
      "+export const y = 2;",
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "index 4444444..0000000",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const legacy = true;",
      "diff --git a/src/before.ts b/src/after.ts",
      "similarity index 95%",
      "rename from src/before.ts",
      "rename to src/after.ts",
      "--- a/src/before.ts",
      "+++ b/src/after.ts",
      "@@ -1,2 +1,2 @@",
      "-export const name = 'before';",
      "+export const name = 'after';",
      "diff --git a/assets/logo.png b/assets/logo.png",
      "new file mode 100644",
      "index 0000000..5555555",
      "Binary files /dev/null and b/assets/logo.png differ",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);

    expect(parsed.totalAdditions).toBe(5);
    expect(parsed.totalDeletions).toBe(3);
    expect(parsed.files).toHaveLength(5);

    expect(parsed.files[0]).toMatchObject({
      path: "src/app.ts",
      status: "modified",
      isBinary: false,
      additions: 2,
      deletions: 1,
    });
    expect(parsed.files[0]?.hunks[0]).toMatchObject({
      oldStart: 10,
      oldLines: 3,
      newStart: 10,
      newLines: 4,
      header: "export function run() {",
    });

    expect(parsed.files[1]).toMatchObject({
      path: "src/new.ts",
      status: "added",
      additions: 2,
      deletions: 0,
    });

    expect(parsed.files[2]).toMatchObject({
      path: "src/old.ts",
      status: "deleted",
      additions: 0,
      deletions: 1,
    });

    expect(parsed.files[3]).toMatchObject({
      path: "src/after.ts",
      oldPath: "src/before.ts",
      status: "renamed",
      additions: 1,
      deletions: 1,
    });

    expect(parsed.files[4]).toMatchObject({
      path: "assets/logo.png",
      status: "added",
      isBinary: true,
      additions: 0,
      deletions: 0,
    });
  });

  it("handles quoted filenames with spaces", () => {
    const diff = [
      'diff --git "a/src/my file.ts" "b/src/my file.ts"',
      '--- "a/src/my file.ts"',
      '+++ "b/src/my file.ts"',
      "@@ -1 +1 @@",
      "-const x = 1;",
      "+const x = 2;",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    expect(parsed.files[0]?.path).toBe("src/my file.ts");
    expect(parsed.files[0]?.additions).toBe(1);
    expect(parsed.files[0]?.deletions).toBe(1);
  });

  it("handles copied files and GIT binary patch", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a-copy.ts",
      "copy from src/a.ts",
      "copy to src/a-copy.ts",
      "diff --git a/assets/icon.bin b/assets/icon.bin",
      "GIT binary patch",
      "literal 0",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    expect(parsed.files[0]).toMatchObject({
      path: "src/a-copy.ts",
      oldPath: "src/a.ts",
      status: "copied",
    });
    expect(parsed.files[1]).toMatchObject({
      path: "assets/icon.bin",
      isBinary: true,
    });
  });
});

describe("ignore globs", () => {
  it("ignores lockfiles, dist, vendor, generated, and minified files", () => {
    expect(isIgnoredPath("pnpm-lock.yaml")).toBe(true);
    expect(isIgnoredPath("packages/api/package-lock.json")).toBe(true);
    expect(isIgnoredPath("dist/index.js")).toBe(true);
    expect(isIgnoredPath("apps/web/.next/static/chunk.js")).toBe(true);
    expect(isIgnoredPath("vendor/github.com/pkg/errors/errors.go")).toBe(true);
    expect(isIgnoredPath("public/app.min.js")).toBe(true);
    expect(isIgnoredPath("src/schema.generated.ts")).toBe(true);
    expect(isIgnoredPath("src/app.ts")).toBe(false);
    expect(isIgnoredPath("src/app.ts", ["src/app.ts"])).toBe(true);
  });

  it("filters ignored diff files while preserving source files", () => {
    const parsed = parseUnifiedDiff(
      [
        "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
        "--- a/pnpm-lock.yaml",
        "+++ b/pnpm-lock.yaml",
        "@@ -1 +1 @@",
        "-a: 1",
        "+a: 2",
        "diff --git a/src/index.ts b/src/index.ts",
        "--- a/src/index.ts",
        "+++ b/src/index.ts",
        "@@ -1 +1 @@",
        "-export const a = 1;",
        "+export const a = 2;",
      ].join("\n"),
    );

    const filtered = filterIgnoredDiffFiles(parsed.files);
    expect(filtered.ignoredPaths).toEqual(["pnpm-lock.yaml"]);
    expect(filtered.included.map((f) => f.path)).toEqual(["src/index.ts"]);
  });
});
