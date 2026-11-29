export interface RedactionResult {
  redacted: string;
  redactionCount: number;
}

const REDACTED_MARKER = "[REDACTED]";

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const TOKEN_PATTERNS: readonly RegExp[] = [
  // GitHub tokens (classic PATs, OAuth, app installation/user tokens, fine-grained PATs)
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  // Anthropic API keys
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  // OpenAI / Stripe style secret keys
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  // AWS access key IDs
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Slack tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // JWTs (header.payload.signature)
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  // Authorization Bearer tokens
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
];

const ENV_SECRET_LINE_RE =
  /^([+-]?[ \t]*(?:export[ \t]+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH_TOKEN|CLIENT_SECRET|WEBHOOK_SECRET|DATABASE_URL|REDIS_URL)[A-Z0-9_]*[ \t]*[:=][ \t]*)(.+)$/gm;

const PLACEHOLDER_RE =
  /^(?:replace-with-|your[-_]|example|changeme|dummy|test[-_]?placeholder|<[^>]+>|\*{3,}|\[REDACTED\]|""|''|null|undefined)$/i;

function isPlaceholderValue(rawValue: string): boolean {
  const trimmed = rawValue.trim().replace(/^["']|["']$/g, "");
  if (trimmed.length === 0) {
    return true;
  }
  if (PLACEHOLDER_RE.test(trimmed)) {
    return true;
  }
  return trimmed.toLowerCase().startsWith("replace-with-");
}

/**
 * Redacts private key blocks, common API/auth token formats, and secret-bearing
 * env-like `KEY=value` lines before sending PR content to an LLM.
 * Never logs or returns matched secret values.
 */
export function redactSecrets(input: string): RedactionResult {
  let redactionCount = 0;

  let current = input.replace(PEM_PRIVATE_KEY_RE, () => {
    redactionCount += 1;
    return "[REDACTED_PRIVATE_KEY]";
  });

  for (const pattern of TOKEN_PATTERNS) {
    current = current.replace(pattern, () => {
      redactionCount += 1;
      return REDACTED_MARKER;
    });
  }

  current = current.replace(ENV_SECRET_LINE_RE, (fullMatch, prefix: string, value: string) => {
    if (isPlaceholderValue(value)) {
      return fullMatch;
    }
    redactionCount += 1;
    return `${prefix}${REDACTED_MARKER}`;
  });

  return {
    redacted: current,
    redactionCount,
  };
}
