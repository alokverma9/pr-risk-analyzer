import fs from "node:fs/promises";
import path from "node:path";
import { RateLimitedError, UpstreamError, ValidationError } from "@pra/shared";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildRiskEvidence } from "./evidence.js";
import { createRiskScorer } from "./factory.js";
import { OpenCodeRiskScorer } from "./opencode-scorer.js";
import { type LlmAttemptRecord, LlmInvalidOutputError } from "./scorer.js";

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

function makeEvidence() {
  return buildRiskEvidence({
    repository: "acme/web",
    pullNumber: 7,
    title: "Update auth helper",
    author: "dev",
    baseRef: "main",
    headRef: "fix/auth",
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    maxInputTokens: 60_000,
    files: [
      {
        path: "src/auth.ts",
        status: "modified",
        isBinary: false,
        isTest: false,
        additions: 2,
        deletions: 5,
        hunks: [
          {
            header: "-1,5 +1,2 @@",
            lines: [{ type: "delete", content: "export function verifySession() {}" }],
          },
        ],
      },
    ],
    signals: {
      changedFilesTotal: 1,
      changedFilesSupported: 1,
      changedTestFiles: 0,
      ignoredFiles: 0,
      additions: 2,
      deletions: 5,
      totalImpactedFiles: 4,
      impactedTestFiles: 0,
      impactedSourceFiles: 4,
      maxDepthReached: 2,
      impactTruncated: false,
      diffOnlyMode: false,
      breakingChanges: [],
      coverageGaps: ["src/auth.ts"],
      coveredByExistingTests: [],
    },
  });
}

async function loadFixture(name: string): Promise<Record<string, unknown>> {
  const fullPath = path.resolve(import.meta.dirname, "../../../fixtures/llm", name);
  return JSON.parse(await fs.readFile(fullPath, "utf8")) as Record<string, unknown>;
}

describe("OpenCodeRiskScorer and createRiskScorer", () => {
  it("scores a valid OpenCode response with bearer auth and forced tool choice", async () => {
    const validFixture = await loadFixture("valid-opencode-response.json");
    let capturedAuth: string | null = null;
    let capturedBody: Record<string, unknown> | undefined;

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", async ({ request }) => {
        capturedAuth = request.headers.get("authorization");
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(validFixture);
      }),
    );

    const scorer = createRiskScorer({
      provider: "opencode",
      opencodeApiKey: "test-opencode-key",
      model: "gpt-5",
      maxOutputTokens: 2048,
    });

    const attempts: LlmAttemptRecord[] = [];
    const result = await scorer.score(makeEvidence(), {
      onAttempt: (record) => {
        attempts.push(record);
      },
    });

    expect(capturedAuth).toBe("Bearer test-opencode-key");
    expect(capturedBody?.["tool_choice"]).toEqual({
      type: "function",
      function: { name: "submit_risk_assessment" },
    });
    expect(result.provider).toBe("opencode");
    expect(result.assessment.score).toBe(62);
    expect(result.assessment.level).toBe("high");
    expect(result.totalInputTokens).toBe(1150);
    expect(result.totalOutputTokens).toBe(190);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.status).toBe("ok");
  });

  it("performs one repair retry on malformed tool arguments and throws LlmInvalidOutputError if still invalid", async () => {
    const malformed = await loadFixture("malformed-opencode-response.json");
    const valid = await loadFixture("valid-opencode-response.json");
    let calls = 0;

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", () => {
        calls += 1;
        return HttpResponse.json(calls === 1 ? malformed : valid);
      }),
    );

    const scorer = new OpenCodeRiskScorer({
      apiKey: "test-opencode-key",
      model: "gpt-5",
      maxOutputTokens: 2048,
    });

    const attempts: LlmAttemptRecord[] = [];
    const result = await scorer.score(makeEvidence(), {
      onAttempt: (record) => {
        attempts.push(record);
      },
    });
    expect(calls).toBe(2);
    expect(attempts.map((a) => a.status)).toEqual(["invalid_output", "ok"]);
    expect(result.totalInputTokens).toBe(900 + 1150);

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", () => HttpResponse.json(malformed)),
    );
    await expect(scorer.score(makeEvidence())).rejects.toBeInstanceOf(LlmInvalidOutputError);
  });

  it("maps HTTP 429, 500, 401, and network errors and validates factory keys", async () => {
    const scorer = new OpenCodeRiskScorer({
      apiKey: "test-opencode-key",
      model: "gpt-5",
      maxOutputTokens: 2048,
    });

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", () =>
        HttpResponse.json({ error: "rate limited" }, { status: 429 }),
      ),
    );
    await expect(scorer.score(makeEvidence())).rejects.toBeInstanceOf(RateLimitedError);

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", () =>
        HttpResponse.json({ error: "server error" }, { status: 500 }),
      ),
    );
    await expect(scorer.score(makeEvidence())).rejects.toSatisfy(
      (err: unknown) => err instanceof UpstreamError && err.retryable,
    );

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", () =>
        HttpResponse.json({ error: "unauthorized" }, { status: 401 }),
      ),
    );
    await expect(scorer.score(makeEvidence())).rejects.toSatisfy(
      (err: unknown) => err instanceof UpstreamError && !err.retryable,
    );

    server.use(
      http.post("https://opencode.ai/zen/v1/chat/completions", () => HttpResponse.error()),
    );
    await expect(scorer.score(makeEvidence())).rejects.toBeInstanceOf(UpstreamError);

    expect(() =>
      createRiskScorer({
        provider: "opencode",
        model: "gpt-5",
        maxOutputTokens: 2048,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      createRiskScorer({
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        maxOutputTokens: 2048,
      }),
    ).toThrow(ValidationError);
  });
});
