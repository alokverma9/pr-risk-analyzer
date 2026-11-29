import fs from "node:fs/promises";
import path from "node:path";
import { RateLimitedError, UpstreamError } from "@pra/shared";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AnthropicRiskScorer, SCORING_TOOL_NAME } from "./anthropic-scorer.js";
import { buildRiskEvidence } from "./evidence.js";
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

describe("AnthropicRiskScorer", () => {
  it("scores a valid recorded response with forced tool use and usage accounting", async () => {
    const validFixture = await loadFixture("valid-response.json");
    let capturedBody: Record<string, unknown> | undefined;

    server.use(
      http.post("https://api.anthropic.com/v1/messages", async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(validFixture);
      }),
    );

    const scorer = new AnthropicRiskScorer({
      apiKey: "test-key-not-real",
      model: "claude-sonnet-4-5",
      maxOutputTokens: 2048,
    });

    const recordedAttempts: LlmAttemptRecord[] = [];
    const result = await scorer.score(makeEvidence(), {
      onAttempt: (record) => {
        recordedAttempts.push(record);
      },
    });

    expect(capturedBody?.["tool_choice"]).toEqual({ type: "tool", name: SCORING_TOOL_NAME });
    expect(result.assessment.score).toBe(62);
    expect(result.assessment.level).toBe("high");
    expect(result.totalInputTokens).toBe(1240);
    expect(result.totalOutputTokens).toBe(215);
    expect(recordedAttempts).toHaveLength(1);
    expect(recordedAttempts[0]?.status).toBe("ok");
  });

  it("performs one repair retry when output is malformed and succeeds on attempt 2", async () => {
    const malformedFixture = await loadFixture("malformed-response.json");
    const validFixture = await loadFixture("valid-response.json");
    let callCount = 0;

    server.use(
      http.post("https://api.anthropic.com/v1/messages", () => {
        callCount += 1;
        return HttpResponse.json(callCount === 1 ? malformedFixture : validFixture);
      }),
    );

    const scorer = new AnthropicRiskScorer({
      apiKey: "test-key-not-real",
      model: "claude-sonnet-4-5",
      maxOutputTokens: 2048,
    });

    const recordedAttempts: LlmAttemptRecord[] = [];
    const result = await scorer.score(makeEvidence(), {
      onAttempt: (record) => {
        recordedAttempts.push(record);
      },
    });

    expect(callCount).toBe(2);
    expect(recordedAttempts.map((a) => a.status)).toEqual(["invalid_output", "ok"]);
    expect(result.totalInputTokens).toBe(1100 + 1240);
    expect(result.totalOutputTokens).toBe(90 + 215);
  });

  it("throws LlmInvalidOutputError when repair retry also fails validation", async () => {
    const malformedFixture = await loadFixture("malformed-response.json");

    server.use(
      http.post("https://api.anthropic.com/v1/messages", () => {
        return HttpResponse.json(malformedFixture);
      }),
    );

    const scorer = new AnthropicRiskScorer({
      apiKey: "test-key-not-real",
      model: "claude-sonnet-4-5",
      maxOutputTokens: 2048,
    });

    const recordedAttempts: LlmAttemptRecord[] = [];
    await expect(
      scorer.score(makeEvidence(), {
        onAttempt: (record) => {
          recordedAttempts.push(record);
        },
      }),
    ).rejects.toBeInstanceOf(LlmInvalidOutputError);

    expect(recordedAttempts).toHaveLength(2);
    expect(recordedAttempts.every((a) => a.status === "invalid_output")).toBe(true);
  });

  it("maps 429, 5xx, 401, and network timeouts to typed AppErrors and records error usage", async () => {
    const scorer = new AnthropicRiskScorer({
      apiKey: "test-key-not-real",
      model: "claude-sonnet-4-5",
      maxOutputTokens: 2048,
    });

    server.use(
      http.post("https://api.anthropic.com/v1/messages", () =>
        HttpResponse.json(
          { type: "error", error: { type: "rate_limit_error", message: "Too many requests" } },
          { status: 429 },
        ),
      ),
    );
    const rateAttempts: LlmAttemptRecord[] = [];
    await expect(
      scorer.score(makeEvidence(), { onAttempt: (r) => void rateAttempts.push(r) }),
    ).rejects.toBeInstanceOf(RateLimitedError);
    expect(rateAttempts[0]?.status).toBe("error");

    server.use(
      http.post("https://api.anthropic.com/v1/messages", () =>
        HttpResponse.json(
          { type: "error", error: { type: "api_error", message: "Internal error" } },
          { status: 500 },
        ),
      ),
    );
    await expect(scorer.score(makeEvidence())).rejects.toMatchObject({
      retryable: true,
    });

    server.use(
      http.post("https://api.anthropic.com/v1/messages", () =>
        HttpResponse.json(
          { type: "error", error: { type: "authentication_error", message: "Invalid key" } },
          { status: 401 },
        ),
      ),
    );
    await expect(scorer.score(makeEvidence())).rejects.toSatisfy(
      (err: unknown) => err instanceof UpstreamError && !err.retryable,
    );
  });

  it("handles missing tool_use block via repair retry and maps connection/timeout errors", async () => {
    const validFixture = await loadFixture("valid-response.json");
    let calls = 0;
    server.use(
      http.post("https://api.anthropic.com/v1/messages", () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json({
            id: "msg_no_tool",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-5",
            content: [{ type: "text", text: "I refuse to use the tool." }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 20 },
          });
        }
        return HttpResponse.json(validFixture);
      }),
    );

    const scorer = new AnthropicRiskScorer({
      apiKey: "test-key-not-real",
      model: "claude-sonnet-4-5",
      maxOutputTokens: 2048,
    });

    const result = await scorer.score(makeEvidence());
    expect(calls).toBe(2);
    expect(result.assessment.score).toBe(62);

    server.use(http.post("https://api.anthropic.com/v1/messages", () => HttpResponse.error()));
    await expect(scorer.score(makeEvidence())).rejects.toBeInstanceOf(UpstreamError);
  });
});
