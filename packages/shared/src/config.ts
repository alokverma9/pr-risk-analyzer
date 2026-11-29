import { z } from "zod";
import {
  DEFAULT_IMPACT_MAX_DEPTH,
  DEFAULT_IMPACT_MAX_NODES,
  DEFAULT_JOB_ATTEMPTS,
  DEFAULT_LLM_MAX_INPUT_TOKENS,
  DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  DEFAULT_LLM_MODEL,
  DEFAULT_LLM_PROVIDER,
  DEFAULT_LOG_LEVEL,
  DEFAULT_MAX_DIFF_BYTES,
  DEFAULT_MAX_GRAPH_FILES,
  DEFAULT_MAX_TARBALL_MB,
  DEFAULT_NODE_ENV,
  DEFAULT_OPENCODE_BASE_URL,
  DEFAULT_PORT,
  DEFAULT_REPO_DAILY_TOKEN_BUDGET,
  DEFAULT_SESSION_TTL_HOURS,
  DEFAULT_WORKER_CONCURRENCY,
  DEFAULT_WORKER_HTTP_PORT,
} from "./constants.js";
import { ValidationError } from "./errors.js";

const PEM_HEADER = "-----BEGIN ";
const PEM_FOOTER = "-----END ";
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Decodes a GitHub App private key from raw PEM, `\n`-escaped PEM, or base64-encoded PEM.
 * Throws a ValidationError without echoing key material when the format is invalid.
 */
export function decodePrivateKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("Invalid GITHUB_APP_PRIVATE_KEY: value must not be empty");
  }

  const normalizedEscapes = trimmed.replaceAll("\\n", "\n");
  if (normalizedEscapes.includes(PEM_HEADER) && normalizedEscapes.includes(PEM_FOOTER)) {
    return normalizedEscapes;
  }

  const compactBase64 = trimmed.replace(/\s+/g, "");
  if (compactBase64.length % 4 !== 0 || !BASE64_PATTERN.test(compactBase64)) {
    throw new ValidationError("Invalid GITHUB_APP_PRIVATE_KEY: expected PEM or base64-encoded PEM");
  }

  const decoded = Buffer.from(compactBase64, "base64").toString("utf8").replaceAll("\\n", "\n");
  if (!decoded.includes(PEM_HEADER) || !decoded.includes(PEM_FOOTER)) {
    throw new ValidationError(
      "Invalid GITHUB_APP_PRIVATE_KEY: decoded value does not contain a valid PEM block",
    );
  }

  return decoded;
}

function emptyStringToUndefined(value: unknown): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
}

const privateKeySchema = z
  .string()
  .trim()
  .min(1, "Required")
  .transform((value, ctx) => {
    try {
      return decodePrivateKey(value);
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "Expected PEM or base64-encoded PEM",
      });
      return z.NEVER;
    }
  });

const positiveIntFromEnv = (defaultValue: number) =>
  z.coerce.number().int().positive().default(defaultValue);

/** Canonical environment variable schema matching docs/TECH_STACK.md §8. */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default(DEFAULT_NODE_ENV),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default(DEFAULT_LOG_LEVEL),
    PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_PORT),
    WORKER_HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_WORKER_HTTP_PORT),
    PUBLIC_BASE_URL: z.string().trim().pipe(z.url("Must be a valid URL")),
    DATABASE_URL: z
      .string()
      .trim()
      .min(1, "Required")
      .refine(
        (value) => value.startsWith("postgres://") || value.startsWith("postgresql://"),
        "Must be a PostgreSQL connection URL",
      ),
    REDIS_URL: z
      .string()
      .trim()
      .min(1, "Required")
      .refine(
        (value) => value.startsWith("redis://") || value.startsWith("rediss://"),
        "Must be a Redis connection URL",
      ),
    GITHUB_APP_ID: z.coerce.number().int().positive("Must be a positive integer"),
    GITHUB_APP_PRIVATE_KEY: privateKeySchema,
    GITHUB_WEBHOOK_SECRET: z.string().min(1, "Required"),
    GITHUB_WEBHOOK_SECRET_PREVIOUS: z.preprocess(
      emptyStringToUndefined,
      z.string().min(1).optional(),
    ),
    GITHUB_CLIENT_ID: z.string().trim().min(1, "Required"),
    GITHUB_CLIENT_SECRET: z.string().min(1, "Required"),
    SESSION_TTL_HOURS: positiveIntFromEnv(DEFAULT_SESSION_TTL_HOURS),
    METRICS_TOKEN: z.string().min(1, "Required"),
    LLM_PROVIDER: z.enum(["anthropic", "opencode"]).default(DEFAULT_LLM_PROVIDER),
    ANTHROPIC_API_KEY: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
    OPENCODE_API_KEY: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
    OPENCODE_BASE_URL: z
      .string()
      .trim()
      .pipe(z.url("Must be a valid URL"))
      .default(DEFAULT_OPENCODE_BASE_URL),
    LLM_MODEL: z.string().trim().min(1, "Required").default(DEFAULT_LLM_MODEL),
    LLM_MAX_INPUT_TOKENS: positiveIntFromEnv(DEFAULT_LLM_MAX_INPUT_TOKENS),
    LLM_MAX_OUTPUT_TOKENS: positiveIntFromEnv(DEFAULT_LLM_MAX_OUTPUT_TOKENS),
    REPO_DAILY_TOKEN_BUDGET: positiveIntFromEnv(DEFAULT_REPO_DAILY_TOKEN_BUDGET),
    WORKER_CONCURRENCY: positiveIntFromEnv(DEFAULT_WORKER_CONCURRENCY),
    JOB_ATTEMPTS: positiveIntFromEnv(DEFAULT_JOB_ATTEMPTS),
    MAX_DIFF_BYTES: positiveIntFromEnv(DEFAULT_MAX_DIFF_BYTES),
    MAX_TARBALL_MB: positiveIntFromEnv(DEFAULT_MAX_TARBALL_MB),
    MAX_GRAPH_FILES: positiveIntFromEnv(DEFAULT_MAX_GRAPH_FILES),
    IMPACT_MAX_DEPTH: positiveIntFromEnv(DEFAULT_IMPACT_MAX_DEPTH),
    IMPACT_MAX_NODES: positiveIntFromEnv(DEFAULT_IMPACT_MAX_NODES),
    // Set to "1" or "true" behind a trusted reverse proxy (e.g. Caddy) so that
    // X-Forwarded-For is used for real client IPs in rate limiting (H-04).
    // Accepts "true" (trust all), "false" / empty (direct), or a hop count string like "1".
    // The value is passed verbatim to Fastify's trustProxy option.
    TRUST_PROXY: z.preprocess(
      emptyStringToUndefined,
      z
        .union([z.literal("true"), z.literal("false"), z.string().min(1)])
        .transform((v): boolean | string => {
          if (v === "true") return true;
          if (v === "false") return false;
          return v;
        })
        .optional(),
    ),
  })
  .superRefine((data, ctx) => {
    if (data.LLM_PROVIDER === "anthropic" && data.ANTHROPIC_API_KEY === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["ANTHROPIC_API_KEY"],
        message: "Required when LLM_PROVIDER is anthropic",
      });
    }
    if (data.LLM_PROVIDER === "opencode" && data.OPENCODE_API_KEY === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["OPENCODE_API_KEY"],
        message: "Required when LLM_PROVIDER is opencode",
      });
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

/**
 * Parses and validates environment variables at startup.
 * Fails fast on missing or invalid values and never includes secret values in errors or logs.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? issue.path.join(".") : "env";
        return `${key} (${issue.message})`;
      })
      .join("; ");

    throw new ValidationError(`Invalid environment configuration: ${details}`);
  }

  return parsed.data;
}
