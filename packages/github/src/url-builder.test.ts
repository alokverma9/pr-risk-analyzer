import { ValidationError } from "@pra/shared";
import { describe, expect, it } from "vitest";
import {
  assertPositiveInt,
  assertSafeRef,
  assertSafeSegment,
  buildCompareDiffPath,
  buildFileContentPath,
  buildGithubUrl,
  buildIssueCommentPath,
  buildIssueCommentsPath,
  buildPullFilesPath,
  buildPullRequestPath,
  buildTarballPath,
  encodeSafeRepoPath,
  normalizeGithubBaseUrl,
} from "./url-builder.js";

describe("url-builder", () => {
  describe("normalizeGithubBaseUrl", () => {
    it("normalizes trailing slashes on valid http/https URLs", () => {
      expect(normalizeGithubBaseUrl("https://api.github.com/")).toBe("https://api.github.com");
      expect(normalizeGithubBaseUrl("http://127.0.0.1:4000///")).toBe("http://127.0.0.1:4000");
    });

    it("rejects invalid protocols, credentials, queries, and hashes", () => {
      expect(() => normalizeGithubBaseUrl("not-a-url")).toThrow(ValidationError);
      expect(() => normalizeGithubBaseUrl("file:///etc/passwd")).toThrow(ValidationError);
      expect(() => normalizeGithubBaseUrl("https://user:pass@api.github.com")).toThrow(
        ValidationError,
      );
      expect(() => normalizeGithubBaseUrl("https://api.github.com?foo=bar")).toThrow(
        ValidationError,
      );
      expect(() => normalizeGithubBaseUrl("https://api.github.com#frag")).toThrow(ValidationError);
    });
  });

  describe("SSRF and path traversal guards", () => {
    it("rejects full URLs and traversal in owner/repo/ref/path", () => {
      expect(() => assertSafeSegment("https://evil.com/x", "owner")).toThrow(ValidationError);
      expect(() => assertSafeSegment("../other", "repo")).toThrow(ValidationError);
      expect(() => assertSafeSegment("owner/sub", "owner")).toThrow(ValidationError);
      expect(() => assertSafeSegment("", "owner")).toThrow(ValidationError);

      expect(() => assertSafeRef("https://evil.com/ref", "ref")).toThrow(ValidationError);
      expect(() => assertSafeRef("main..evil", "ref")).toThrow(ValidationError);
      expect(() => assertSafeRef("main?token=1", "ref")).toThrow(ValidationError);

      expect(() => assertPositiveInt(0, "pullNumber")).toThrow(ValidationError);
      expect(() => assertPositiveInt(-1, "pullNumber")).toThrow(ValidationError);
      expect(() => assertPositiveInt(1.5, "pullNumber")).toThrow(ValidationError);

      expect(() => encodeSafeRepoPath("/etc/passwd")).toThrow(ValidationError);
      expect(() => encodeSafeRepoPath("src/../secret.ts")).toThrow(ValidationError);
      expect(() => encodeSafeRepoPath("https://evil.com/file.ts")).toThrow(ValidationError);
      expect(() => encodeSafeRepoPath("src/a?b=1")).toThrow(ValidationError);
    });

    it("encodes valid repository paths and builds expected GitHub paths", () => {
      expect(encodeSafeRepoPath("src/rate limiter/index.ts")).toBe("src/rate%20limiter/index.ts");
      expect(buildPullRequestPath("acme", "web-app", 42)).toBe("/repos/acme/web-app/pulls/42");
      expect(buildCompareDiffPath("acme", "web-app", "bbb", "aaa")).toBe(
        "/repos/acme/web-app/compare/bbb...aaa",
      );
      expect(buildPullFilesPath("acme", "web-app", 42)).toBe("/repos/acme/web-app/pulls/42/files");
      expect(buildTarballPath("acme", "web-app", "aaa")).toBe("/repos/acme/web-app/tarball/aaa");
      expect(buildFileContentPath("acme", "web-app", "src/index.ts", "bbb")).toBe(
        "/repos/acme/web-app/contents/src/index.ts?ref=bbb",
      );
      expect(buildIssueCommentsPath("acme", "web-app", 42)).toBe(
        "/repos/acme/web-app/issues/42/comments",
      );
      expect(buildIssueCommentPath("acme", "web-app", 9002)).toBe(
        "/repos/acme/web-app/issues/comments/9002",
      );
    });

    it("resolves relative paths against fixed base URL and rejects protocol-relative paths", () => {
      expect(buildGithubUrl("https://api.github.com", "/repos/acme/web-app/pulls/42")).toBe(
        "https://api.github.com/repos/acme/web-app/pulls/42",
      );
      expect(() => buildGithubUrl("https://api.github.com", "//evil.com/steal")).toThrow(
        ValidationError,
      );
    });
  });
});
