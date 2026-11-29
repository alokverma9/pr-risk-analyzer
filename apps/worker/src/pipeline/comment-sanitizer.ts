export const PR_COMMENT_MARKER = "<!-- pr-risk-analyzer:v1 -->";
export const PR_COMMENT_MAX_LENGTH = 60_000;

const ALLOWED_STRUCTURAL_TAGS = new Set([
  "<details>",
  "</details>",
  "<summary>",
  "</summary>",
  "<sub>",
  "</sub>",
]);

export interface SanitizeCommentOptions {
  allowlistedUrls?: readonly string[] | undefined;
}

function isAllowlistedUrl(rawUrl: string, allowlistedUrls: readonly string[]): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return false;
  }

  for (const allowed of allowlistedUrls) {
    if (trimmed === allowed) {
      return true;
    }
    try {
      const candidate = new URL(trimmed);
      const base = new URL(allowed);
      if (
        (candidate.protocol === "https:" || candidate.protocol === "http:") &&
        candidate.origin === base.origin
      ) {
        return true;
      }
    } catch {
      // Invalid URL cannot be allowlisted.
    }
  }

  return false;
}

function stripAllHtml(input: string): string {
  const withoutComments = input.replace(/<!--[\s\S]*?-->/g, "");
  return withoutComments.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?>/g, "");
}

/**
 * Strips all HTML comments and tags except the PR comment marker and
 * the allowed structural tags (`<details>`, `<summary>`, `<sub>`).
 */
function stripDisallowedHtml(input: string): string {
  // Remove HTML comments other than the exact PR comment marker.
  const withoutComments = input.replace(/<!--[\s\S]*?-->/g, (match) =>
    match === PR_COMMENT_MARKER ? match : "",
  );

  // Remove HTML tags other than exact attribute-free structural tags.
  return withoutComments.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?>/g, (tag) => {
    const normalized = tag.toLowerCase();
    return ALLOWED_STRUCTURAL_TAGS.has(normalized) ? normalized : "";
  });
}

/**
 * Removes Markdown image embeds (`![alt](url)`) and neutralizes non-allowlisted links (`[text](url)`).
 */
function sanitizeLinksAndImages(input: string, allowlistedUrls: readonly string[]): string {
  // Strip Markdown images completely (including reference-style or inline).
  let result = input.replace(/!\[[^\]]*\]\([^)]*\)/g, "");

  // Neutralize non-allowlisted Markdown links while keeping link text (supports 1 level of parens in URLs).
  result = result.replace(
    /\[([^\]]+)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)\)/g,
    (full, text: string, url: string) => {
      if (isAllowlistedUrl(url, allowlistedUrls)) {
        return full;
      }
      return text;
    },
  );

  // Neutralize bare http(s):// URLs outside of allowlisted Markdown links.
  result = result.replace(/\bhttps?:\/\/[^\s)>\]`]+/gi, (url, offset: number, source: string) => {
    // Keep if preceded by `](` (already validated as an allowlisted Markdown link).
    if (offset >= 2 && source.slice(offset - 2, offset) === "](") {
      return url;
    }
    if (isAllowlistedUrl(url, allowlistedUrls)) {
      return url;
    }
    return url.replace(/^https?:\/\//i, "");
  });

  return result;
}

/**
 * Neutralizes GitHub `@mentions` with a zero-width space (`@\u200bname`)
 * and escapes `#123` issue/PR references (`\#123`).
 */
function neutralizeMentionsAndRefs(input: string): string {
  // Neutralize @mentions (avoid double-inserting \u200b if already present).
  const withoutMentions = input.replace(
    /(^|[^A-Za-z0-9_])@([A-Za-z0-9](?:[A-Za-z0-9-]|\/[A-Za-z0-9])*)/g,
    (_match, prefix: string, handle: string) => `${prefix}@\u200b${handle}`,
  );

  // Escape #123 issue/PR refs when not already escaped and not part of an allowlisted URL fragment.
  return withoutMentions.replace(
    /(^|[\s([{"'`])#(\d+)\b/g,
    (_match, prefix: string, digits: string) => `${prefix}\\#${digits}`,
  );
}

/**
 * Sanitizes untrusted inline text (e.g. LLM summary, explanations, file paths)
 * before interpolation into a PR comment template.
 */
export function sanitizeInlineText(input: string): string {
  const withoutHtml = stripAllHtml(input);
  const withoutLinks = sanitizeLinksAndImages(withoutHtml, []);
  return neutralizeMentionsAndRefs(withoutLinks).replace(/\r\n/g, "\n").trim();
}

/**
 * Sanitizes a full rendered PR comment body per SECURITY.md M-04:
 * - Preserves only `<!-- pr-risk-analyzer:v1 -->` and `<details>`, `<summary>`, `<sub>`
 * - Strips all other HTML and all images
 * - Strips non-allowlisted links
 * - Neutralizes `@mentions` (`@\u200bname`) and escapes `#123` refs
 */
export function sanitizeCommentMarkdown(
  markdown: string,
  options?: SanitizeCommentOptions,
): string {
  const allowlistedUrls = options?.allowlistedUrls ?? [];
  const withoutHtml = stripDisallowedHtml(markdown);
  const withoutLinks = sanitizeLinksAndImages(withoutHtml, allowlistedUrls);
  return neutralizeMentionsAndRefs(withoutLinks);
}
