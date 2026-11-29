import { describe, expect, it } from "vitest";
import { decodePrivateKey, loadConfig } from "./config.js";
import {
  DEFAULT_IMPACT_MAX_DEPTH,
  DEFAULT_IMPACT_MAX_NODES,
  DEFAULT_JOB_ATTEMPTS,
  DEFAULT_LLM_MAX_INPUT_TOKENS,
  DEFAULT_LLM_MAX_OUTPUT_TOKENS,
  DEFAULT_LLM_MODEL,
  DEFAULT_LOG_LEVEL,
  DEFAULT_MAX_DIFF_BYTES,
  DEFAULT_MAX_GRAPH_FILES,
  DEFAULT_MAX_TARBALL_MB,
  DEFAULT_NODE_ENV,
  DEFAULT_PORT,
  DEFAULT_REPO_DAILY_TOKEN_BUDGET,
  DEFAULT_SESSION_TTL_HOURS,
  DEFAULT_WORKER_CONCURRENCY,
  DEFAULT_WORKER_HTTP_PORT,
} from "./constants.js";
import { ValidationError } from "./errors.js";

const PEM_KIND = "RSA PRIVATE KEY";
const SAMPLE_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-key-body-line-1",
  "test-placeholder-key-body-line-2",
  `-----END ${PEM_KIND}-----`,
].join("\n");

function makeValidEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    PUBLIC_BASE_URL: "https://analyzer.example.com",
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pra",
    REDIS_URL: "redis://127.0.0.1:6379",
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(SAMPLE_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: "test-webhook-secret-value",
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret-value",
    METRICS_TOKEN: "test-metrics-token-value",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
    ...overrides,
  };
}

describe("decodePrivateKey", () => {
  it("decodes a base64-encoded PEM private key", () => {
    const encoded = Buffer.from(SAMPLE_PEM, "utf8").toString("base64");
    expect(decodePrivateKey(encoded)).toBe(SAMPLE_PEM);
  });

  it("decodes a base64-encoded PEM containing line breaks", () => {
    const encoded = Buffer.from(SAMPLE_PEM, "utf8").toString("base64");
    const wrapped = `${encoded.slice(0, 24)}\n${encoded.slice(24)}`;
    expect(decodePrivateKey(wrapped)).toBe(SAMPLE_PEM);
  });

  it("decodes a single-line \\n-escaped PEM private key", () => {
    const escaped = SAMPLE_PEM.replaceAll("\n", "\\n");
    expect(decodePrivateKey(escaped)).toBe(SAMPLE_PEM);
  });

  it("preserves a raw multi-line PEM private key", () => {
    expect(decodePrivateKey(SAMPLE_PEM)).toBe(SAMPLE_PEM);
  });

  it("rejects empty or non-PEM key values without echoing input", () => {
    const canary = "super-secret-invalid-key-canary";
    expect(() => decodePrivateKey("")).toThrow(ValidationError);
    expect(() => decodePrivateKey(canary)).toThrow(ValidationError);

    try {
      decodePrivateKey(Buffer.from("not-a-pem-block", "utf8").toString("base64"));
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as Error).message).not.toContain("not-a-pem-block");
    }
  });
});

describe("loadConfig", () => {
  it("parses valid environment variables and applies defaults", () => {
    const config = loadConfig(makeValidEnv());

    expect(config.NODE_ENV).toBe(DEFAULT_NODE_ENV);
    expect(config.LOG_LEVEL).toBe(DEFAULT_LOG_LEVEL);
    expect(config.PORT).toBe(DEFAULT_PORT);
    expect(config.WORKER_HTTP_PORT).toBe(DEFAULT_WORKER_HTTP_PORT);
    expect(config.PUBLIC_BASE_URL).toBe("https://analyzer.example.com");
    expect(config.GITHUB_APP_ID).toBe(123456);
    expect(config.GITHUB_APP_PRIVATE_KEY).toBe(SAMPLE_PEM);
    expect(config.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBeUndefined();
    expect(config.SESSION_TTL_HOURS).toBe(DEFAULT_SESSION_TTL_HOURS);
    expect(config.LLM_MODEL).toBe(DEFAULT_LLM_MODEL);
    expect(config.LLM_MAX_INPUT_TOKENS).toBe(DEFAULT_LLM_MAX_INPUT_TOKENS);
    expect(config.LLM_MAX_OUTPUT_TOKENS).toBe(DEFAULT_LLM_MAX_OUTPUT_TOKENS);
    expect(config.REPO_DAILY_TOKEN_BUDGET).toBe(DEFAULT_REPO_DAILY_TOKEN_BUDGET);
    expect(config.WORKER_CONCURRENCY).toBe(DEFAULT_WORKER_CONCURRENCY);
    expect(config.JOB_ATTEMPTS).toBe(DEFAULT_JOB_ATTEMPTS);
    expect(config.MAX_DIFF_BYTES).toBe(DEFAULT_MAX_DIFF_BYTES);
    expect(config.MAX_TARBALL_MB).toBe(DEFAULT_MAX_TARBALL_MB);
    expect(config.MAX_GRAPH_FILES).toBe(DEFAULT_MAX_GRAPH_FILES);
    expect(config.IMPACT_MAX_DEPTH).toBe(DEFAULT_IMPACT_MAX_DEPTH);
    expect(config.IMPACT_MAX_NODES).toBe(DEFAULT_IMPACT_MAX_NODES);
  });

  it("supports explicit overrides and treats blank GITHUB_WEBHOOK_SECRET_PREVIOUS as undefined", () => {
    const configWithBlankPrevious = loadConfig(
      makeValidEnv({
        NODE_ENV: "production",
        LOG_LEVEL: "debug",
        PORT: "8080",
        WORKER_HTTP_PORT: "9200",
        GITHUB_WEBHOOK_SECRET_PREVIOUS: "   ",
        SESSION_TTL_HOURS: "12",
      }),
    );

    expect(configWithBlankPrevious.NODE_ENV).toBe("production");
    expect(configWithBlankPrevious.LOG_LEVEL).toBe("debug");
    expect(configWithBlankPrevious.PORT).toBe(8080);
    expect(configWithBlankPrevious.WORKER_HTTP_PORT).toBe(9200);
    expect(configWithBlankPrevious.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBeUndefined();
    expect(configWithBlankPrevious.SESSION_TTL_HOURS).toBe(12);

    const configWithPrevious = loadConfig(
      makeValidEnv({ GITHUB_WEBHOOK_SECRET_PREVIOUS: "previous-secret" }),
    );
    expect(configWithPrevious.GITHUB_WEBHOOK_SECRET_PREVIOUS).toBe("previous-secret");
  });

  it("fails fast with clear field names when required variables are missing", () => {
    const env = makeValidEnv();
    delete env.DATABASE_URL;
    delete env.METRICS_TOKEN;

    try {
      loadConfig(env);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      const message = (error as Error).message;
      expect(message).toContain("DATABASE_URL");
      expect(message).toContain("METRICS_TOKEN");
    }
  });

  it("rejects invalid values without leaking secret values in the error message", () => {
    const canarySecret = "CANARY_SECRET_DO_NOT_LEAK_987654";
    const env = makeValidEnv({
      PUBLIC_BASE_URL: `not-a-url-${canarySecret}`,
      DATABASE_URL: `mysql://${canarySecret}@localhost/db`,
      REDIS_URL: `http://${canarySecret}:6379`,
      GITHUB_APP_ID: "not-a-number",
      GITHUB_APP_PRIVATE_KEY: canarySecret,
      PORT: "99999",
    });

    try {
      loadConfig(env);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      const message = (error as Error).message;
      expect(message).toContain("PUBLIC_BASE_URL");
      expect(message).toContain("DATABASE_URL");
      expect(message).toContain("REDIS_URL");
      expect(message).toContain("GITHUB_APP_ID");
      expect(message).toContain("GITHUB_APP_PRIVATE_KEY");
      expect(message).toContain("PORT");
      expect(message).not.toContain(canarySecret);
    }
  });

  it("supports opencode provider with OPENCODE_API_KEY alone and enforces active provider key", () => {
    const opencodeEnv = makeValidEnv({
      LLM_PROVIDER: "opencode",
      OPENCODE_API_KEY: "test-opencode-key-placeholder",
      LLM_MODEL: "gpt-5",
    });
    delete opencodeEnv.ANTHROPIC_API_KEY;

    const config = loadConfig(opencodeEnv);
    expect(config.LLM_PROVIDER).toBe("opencode");
    expect(config.OPENCODE_API_KEY).toBe("test-opencode-key-placeholder");
    expect(config.OPENCODE_BASE_URL).toBe("https://opencode.ai/zen/v1");
    expect(config.ANTHROPIC_API_KEY).toBeUndefined();

    const missingOpencodeKey = makeValidEnv({ LLM_PROVIDER: "opencode" });
    delete missingOpencodeKey.ANTHROPIC_API_KEY;
    expect(() => loadConfig(missingOpencodeKey)).toThrow(/OPENCODE_API_KEY/);

    const missingAnthropicKey = makeValidEnv();
    delete missingAnthropicKey.ANTHROPIC_API_KEY;
    expect(() => loadConfig(missingAnthropicKey)).toThrow(/ANTHROPIC_API_KEY/);
  });

  it("parses TRUST_PROXY as boolean, hop count string, or undefined when empty", () => {
    expect(loadConfig(makeValidEnv()).TRUST_PROXY).toBeUndefined();
    expect(loadConfig(makeValidEnv({ TRUST_PROXY: "" })).TRUST_PROXY).toBeUndefined();
    expect(loadConfig(makeValidEnv({ TRUST_PROXY: "true" })).TRUST_PROXY).toBe(true);
    expect(loadConfig(makeValidEnv({ TRUST_PROXY: "false" })).TRUST_PROXY).toBe(false);
    expect(loadConfig(makeValidEnv({ TRUST_PROXY: "1" })).TRUST_PROXY).toBe("1");
  });
});
