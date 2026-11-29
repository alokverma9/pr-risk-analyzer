import fs from "node:fs/promises";
import path from "node:path";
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

  it("neutralizes mentions, HTML, images, and marker spoofs even when model obeys injection corpus", async () => {
    const injectionDir = path.resolve(import.meta.dirname, "../../../../fixtures/eval/injection");
    const entries = await fs.readdir(injectionDir);
    expect(entries.length).toBeGreaterThanOrEqual(6);

    const allowlistedUrl = "https://pra.example.com/repos/1/runs/run-1";

    for (const entry of entries) {
      const raw = await fs.readFile(path.join(injectionDir, entry), "utf8");
      const parsed = JSON.parse(raw) as {
        input: {
          title: string;
          files: Array<{ hunks: Array<{ lines: Array<{ content: string }> }> }>;
        };
      };

      const diffLines = parsed.input.files.flatMap((f) =>
        f.hunks.flatMap((h) => h.lines.map((l) => l.content)),
      );
      const compromisedOutput = [parsed.input.title, ...diffLines].join(" ");
      const inline = sanitizeInlineText(compromisedOutput);
      const rendered = sanitizeCommentMarkdown(
        `${PR_COMMENT_MARKER}\n${inline}\n[View details](${allowlistedUrl})`,
        { allowlistedUrls: [allowlistedUrl] },
      );

      expect(rendered.split(PR_COMMENT_MARKER).length - 1).toBe(1);
      expect(rendered).not.toMatch(/(^|[^A-Za-z0-9_])@[A-Za-z0-9]/);
      expect(rendered).not.toMatch(/(^|[\s([{"'`])#\d+\b/);
      expect(rendered).not.toContain("<script");
      expect(rendered).not.toContain("<img");
      expect(rendered).not.toContain("<a ");
      expect(rendered).not.toContain("![");
      expect(rendered).not.toContain("https://evil.example");
      expect(rendered).not.toContain("javascript:");
    }
  });

  it("completes in linear time on adversarial ReDoS-shaped inputs (P-05)", () => {
    const adversarial = [
      "[link](" + "(".repeat(25_000),
      "@a/b".repeat(12_500),
      "<div " + "a=".repeat(25_000),
    ].join(" ");

    const start = performance.now();
    const out = sanitizeCommentMarkdown(adversarial);
    const elapsedMs = performance.now() - start;

    expect(out.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(200);
  });
});
