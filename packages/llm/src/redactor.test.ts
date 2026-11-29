import { describe, expect, it } from "vitest";
import { redactSecrets } from "./redactor.js";

describe("redactSecrets", () => {
  it("redacts private keys, common tokens, and env-like secrets without leaking values", () => {
    const pemHeader = ["-----BEGIN", "RSA", "PRIVATE KEY-----"].join(" ");
    const pemFooter = ["-----END", "RSA", "PRIVATE KEY-----"].join(" ");
    const ghToken = ["ghp", "1234567890abcdefghij1234567890"].join("_");
    const antToken = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz123456"].join("-");
    const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const jwtToken = [
      "eyJhbGciOiJIUzI1NiJ9",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
      "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ].join(".");

    const input = [
      pemHeader,
      "MIIEowIBAAKCAQEA1234567890abcdef",
      pemFooter,
      `const gh = '${ghToken}';`,
      `const ant = '${antToken}';`,
      `const aws = '${awsKey}';`,
      `const jwt = '${jwtToken}';`,
      "+DATABASE_URL=postgresql://user:supersecretpass@prod.db:5432/app",
      "+API_SECRET=my-actual-production-secret-value",
    ].join("\n");

    const result = redactSecrets(input);
    expect(result.redactionCount).toBe(7);
    expect(result.redacted).not.toContain("MIIEowIBAAKCAQEA");
    expect(result.redacted).not.toContain("ghp_1234567890");
    expect(result.redacted).not.toContain("sk-ant-api03");
    expect(result.redacted).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.redacted).not.toContain("dozjgNryP4J3jVmNHl0w5N");
    expect(result.redacted).not.toContain("supersecretpass");
    expect(result.redacted).not.toContain("my-actual-production-secret-value");
    expect(result.redacted).toContain("[REDACTED_PRIVATE_KEY]");
    expect(result.redacted).toContain("[REDACTED]");
  });

  it("preserves placeholder values in env examples", () => {
    const input = [
      "ANTHROPIC_API_KEY=replace-with-anthropic-api-key",
      "GITHUB_WEBHOOK_SECRET=",
      'JWT_SECRET=""',
    ].join("\n");

    const result = redactSecrets(input);
    expect(result.redactionCount).toBe(0);
    expect(result.redacted).toBe(input);
  });
});
