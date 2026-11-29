import { readFileSync } from "node:fs";

export const PROMPT_VERSION = "v1" as const;

const SYSTEM_PROMPT_URL = new URL("../prompts/v1/system.md", import.meta.url);
const USER_PROMPT_URL = new URL("../prompts/v1/user.md", import.meta.url);

export interface PromptTemplates {
  version: typeof PROMPT_VERSION;
  system: string;
  userTemplate: string;
}

export interface RenderUserPromptInput {
  repository: string;
  pullNumber: number;
  baseSha: string;
  headSha: string;
  truncated: boolean;
  redactionCount: number;
  title: string;
  author: string;
  baseRef: string;
  headRef: string;
  signalsSummary: string;
  diffEvidence: string;
}

let cachedTemplates: PromptTemplates | undefined;

/**
 * Loads the versioned v1 prompt templates from disk (cached after first read).
 */
export function loadPromptTemplates(): PromptTemplates {
  if (cachedTemplates !== undefined) {
    return cachedTemplates;
  }

  cachedTemplates = {
    version: PROMPT_VERSION,
    system: readFileSync(SYSTEM_PROMPT_URL, "utf8").trim(),
    userTemplate: readFileSync(USER_PROMPT_URL, "utf8").trim(),
  };

  return cachedTemplates;
}

/**
 * Neutralizes fence delimiter sequences in untrusted text so PR content
 * cannot break out of `<<<UNTRUSTED_...>>>` blocks.
 */
export function sanitizeFenceContent(value: string): string {
  return value.replaceAll("<<<", "< < <").replaceAll(">>>", "> > >");
}

/**
 * Renders the v1 user prompt with fenced untrusted metadata and diff evidence.
 */
export function renderUserPrompt(input: RenderUserPromptInput): string {
  const { userTemplate } = loadPromptTemplates();
  const replacements: Record<string, string> = {
    "{{repository}}": sanitizeFenceContent(input.repository),
    "{{pullNumber}}": String(input.pullNumber),
    "{{baseSha}}": input.baseSha,
    "{{headSha}}": input.headSha,
    "{{truncated}}": String(input.truncated),
    "{{redactionCount}}": String(input.redactionCount),
    "{{title}}": sanitizeFenceContent(input.title),
    "{{author}}": sanitizeFenceContent(input.author),
    "{{baseRef}}": sanitizeFenceContent(input.baseRef),
    "{{headRef}}": sanitizeFenceContent(input.headRef),
    "{{signalsSummary}}": sanitizeFenceContent(input.signalsSummary),
    "{{diffEvidence}}": sanitizeFenceContent(input.diffEvidence),
  };

  let rendered = userTemplate;
  for (const [token, value] of Object.entries(replacements)) {
    rendered = rendered.replaceAll(token, value);
  }
  return rendered;
}
