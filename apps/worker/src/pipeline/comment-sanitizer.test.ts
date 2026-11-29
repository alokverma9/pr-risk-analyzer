import { describe, expect, it } from "vitest";
import {
  PR_COMMENT_MARKER,
  sanitizeCommentMarkdown,
  sanitizeInlineText,
} from "./comment-sanitizer.js";

describe("comment-sanitizer (M-04)", () => {
  it("neutralizes @mentions with a zero-width space", () => {
    const input = "Review requested by @alice, @org/security-team, and (@bob-dev).";
    const result = sanitizeInlineText(input);

    expect(result).toBe(
      "Review requested by @\u200balice, @\u200borg/security-team, and (@\u200bbob-dev).",
    );
  });

  it("escapes #123 issue and PR references without breaking markdown headings", () => {
    const md = [
      PR_COMMENT_MARKER,
      "## PR risk analysis: Low risk (10/100)",
      "",
      "Fixes #123 and relates to (#456).",
    ].join("\n");

    const result = sanitizeCommentMarkdown(md);
    expect(result).toContain("## PR risk analysis: Low risk (10/100)");
    expect(result).toContain("Fixes \\#123 and relates to (\\#456).");
  });

  it("strips raw HTML tags and comments while preserving marker and structural tags", () => {
    const md = [
      PR_COMMENT_MARKER,
      "<!-- injected comment -->",
      '<script>alert("xss")</script>',
      '<img src="https://evil.com/pixel.png" onerror="alert(1)" />',
      '<div class="x"><a href="https://evil.com">click</a></div>',
      '<details onclick="evil()">',
      "<summary>Impacted downstream modules (1)</summary>",
      "",
      "- `a.ts`",
      "",
      "</details>",
      "<sub>Footer</sub>",
    ].join("\n");

    const result = sanitizeCommentMarkdown(md);
    expect(result).toContain(PR_COMMENT_MARKER);
    expect(result).not.toContain("<!-- injected comment -->");
    expect(result).not.toContain("<script");
    expect(result).not.toContain("<img");
    expect(result).not.toContain("<div");
    expect(result).not.toContain("<a ");
    expect(result).not.toContain("onclick=");
    expect(result).toContain("<summary>Impacted downstream modules (1)</summary>");
    expect(result).toContain("</details>");
    expect(result).toContain("<sub>Footer</sub>");
  });

  it("strips all HTML tags including structural tags in inline untrusted text", () => {
    const result = sanitizeInlineText("<details><summary>Spoof</summary></details>hello");
    expect(result).toBe("Spoofhello");
  });

  it("removes markdown images and non-allowlisted external links", () => {
    const allowlistedUrl = "https://pra.example.com/repos/1/runs/run-1";
    const md = [
      PR_COMMENT_MARKER,
      "![tracker](https://evil.com/track.png)",
      "See [phishing](https://evil.com/login) and [xss](javascript:alert(1)).",
      "Visit https://evil.com/bare for more.",
      `[View details](${allowlistedUrl})`,
    ].join("\n");

    const result = sanitizeCommentMarkdown(md, { allowlistedUrls: [allowlistedUrl] });
    expect(result).not.toContain("![tracker]");
    expect(result).not.toContain("https://evil.com");
    expect(result).not.toContain("javascript:");
    expect(result).toContain("See phishing and xss.");
    expect(result).toContain("Visit evil.com/bare for more.");
    expect(result).toContain(`[View details](${allowlistedUrl})`);
  });
});
