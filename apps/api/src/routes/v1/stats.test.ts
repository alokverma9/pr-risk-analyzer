import { afterEach, describe, expect, it, vi } from "vitest";
import { type PrismaClient, stats } from "@pra/db";
import { createLogger, loadConfig } from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "../../app.js";
import { createInMemorySessionStore, SESSION_COOKIE_NAME } from "../../auth/session-store.js";

const PEM_KIND = "RSA PRIVATE KEY";
const TEST_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-api-key-body",
  `-----END ${PEM_KIND}-----`,
].join("\n");

function makeTestConfig(nodeEnv: "test" | "development" | "production" = "test") {
  return loadConfig({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: "silent",
    PUBLIC_BASE_URL: "http://localhost:3000",
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pr_risk_analyzer",
    REDIS_URL: "redis://127.0.0.1:6379",
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    METRICS_TOKEN: "api-metrics-secret",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
  });
}

describe("/api/v1 stats routes", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("requires authentication in all environments when no session cookie is provided", async () => {
    const sessionStore = createInMemorySessionStore();
    const app = buildApp({
      config: makeTestConfig("development"),
      logger: createLogger({ level: "silent" }),
      db: {} as PrismaClient,
      sessionStore,
    });
    apps.push(app);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/repositories",
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({
      status: 401,
      code: "unauthenticated",
    });
  });

  it("serves repositories, summary, timeseries, runs, and run detail with zod validation", async () => {
    const repoId = "9007199254740993";
    const runId = "11111111-1111-4111-8111-111111111111";

    vi.spyOn(stats, "listRepositories").mockResolvedValue([
      {
        id: repoId,
        fullName: "acme/api",
        isPrivate: true,
        runs30d: 5,
        avgScore30d: 42.5,
        costUsd30d: 0.12,
        lastRunAt: "2026-11-27T10:00:00.000Z",
      },
    ]);
    vi.spyOn(stats, "getRepositorySummary").mockResolvedValue({
      repository: { id: repoId, fullName: "acme/api" },
      range: { from: "2026-10-29", to: "2026-11-28" },
      runs: { total: 5, succeeded: 4, failed: 1, skipped: 0, superseded: 0 },
      latencyMs: { queueWaitP50: 200, queueWaitP95: 400, durationP50: 1500, durationP95: 3000 },
      tokens: { input: 5000, output: 500, costUsd: 0.12 },
      risk: { avgScore: 42.5, distribution: { low: 2, medium: 2, high: 0, critical: 0 } },
    });
    vi.spyOn(stats, "getUsageTimeseries").mockResolvedValue([
      { ts: "2026-11-27", inputTokens: 5000, outputTokens: 500, costUsd: 0.12 },
    ]);
    vi.spyOn(stats, "listRepositoryRuns").mockResolvedValue({
      items: [
        {
          id: runId,
          prNumber: 42,
          prTitle: "Refactor billing",
          headSha: "a".repeat(40),
          status: "succeeded",
          score: 71,
          level: "high",
          durationMs: 23100,
          queueWaitMs: 380,
          costUsd: 0.021,
          queuedAt: "2026-11-27T10:12:00.000Z",
        },
      ],
      nextCursor: null,
    });
    vi.spyOn(stats, "getRunDetail").mockResolvedValue({
      id: runId,
      repositoryId: repoId,
      status: "succeeded",
      skipReason: null,
      attempt: 1,
      pullRequest: {
        number: 42,
        title: "Refactor billing",
        url: "https://github.com/acme/api/pull/42",
      },
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      timings: {
        queueWaitMs: 380,
        durationMs: 23100,
        stages: { fetch_diff: 410, llm: 13500 },
      },
      assessment: null,
      impact: { truncated: false, items: [] },
      usage: [],
    });

    const sessionStore = createInMemorySessionStore();
    const sessionId = await sessionStore.create(
      {
        userId: "42",
        login: "octocat",
        avatarUrl: "https://avatars.githubusercontent.com/u/42",
        repoIds: [BigInt(repoId)],
      },
      3600,
    );
    const cookieHeader = `${SESSION_COOKIE_NAME}=${sessionId}`;

    const app = buildApp({
      config: makeTestConfig("test"),
      logger: createLogger({ level: "silent" }),
      db: {} as PrismaClient,
      sessionStore,
      now: () => new Date("2026-11-28T12:00:00.000Z"),
    });
    apps.push(app);

    const reposRes = await app.inject({
      method: "GET",
      url: "/api/v1/repositories",
      headers: { cookie: cookieHeader },
    });
    expect(reposRes.statusCode).toBe(200);
    expect(reposRes.json()).toMatchObject({
      items: [{ id: repoId, fullName: "acme/api" }],
    });

    const summaryRes = await app.inject({
      method: "GET",
      url: `/api/v1/repositories/${repoId}/summary`,
      headers: { cookie: cookieHeader },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json()).toMatchObject({
      repository: { id: repoId, fullName: "acme/api" },
      runs: { total: 5, succeeded: 4 },
    });

    const tsRes = await app.inject({
      method: "GET",
      url: `/api/v1/repositories/${repoId}/timeseries?metric=usage&granularity=day`,
      headers: { cookie: cookieHeader },
    });
    expect(tsRes.statusCode).toBe(200);
    expect(tsRes.json()).toEqual({
      metric: "usage",
      granularity: "day",
      points: [{ ts: "2026-11-27", inputTokens: 5000, outputTokens: 500, costUsd: 0.12 }],
    });

    const runsRes = await app.inject({
      method: "GET",
      url: `/api/v1/repositories/${repoId}/runs?limit=25`,
      headers: { cookie: cookieHeader },
    });
    expect(runsRes.statusCode).toBe(200);
    expect(runsRes.json()).toMatchObject({
      items: [{ id: runId, prNumber: 42 }],
      nextCursor: null,
    });

    const detailRes = await app.inject({
      method: "GET",
      url: `/api/v1/runs/${runId}`,
      headers: { cookie: cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json()).toMatchObject({
      id: runId,
      pullRequest: { number: 42, title: "Refactor billing" },
    });
    expect(detailRes.json()).not.toHaveProperty("repositoryId");
  });

  it("validates date ranges and cursors with 400", async () => {
    const sessionStore = createInMemorySessionStore();
    const sessionId = await sessionStore.create(
      {
        userId: "42",
        login: "octocat",
        avatarUrl: "https://avatars.githubusercontent.com/u/42",
        repoIds: [123n],
      },
      3600,
    );
    const cookieHeader = `${SESSION_COOKIE_NAME}=${sessionId}`;

    const app = buildApp({
      config: makeTestConfig("test"),
      logger: createLogger({ level: "silent" }),
      db: {} as PrismaClient,
      sessionStore,
    });
    apps.push(app);

    const badRangeRes = await app.inject({
      method: "GET",
      url: "/api/v1/repositories?from=2026-11-28&to=2026-11-01",
      headers: { cookie: cookieHeader },
    });
    expect(badRangeRes.statusCode).toBe(400);

    const tooLongRangeRes = await app.inject({
      method: "GET",
      url: "/api/v1/repositories?from=2025-01-01&to=2026-11-01",
      headers: { cookie: cookieHeader },
    });
    expect(tooLongRangeRes.statusCode).toBe(400);

    const badCursorRes = await app.inject({
      method: "GET",
      url: "/api/v1/repositories/123/runs?cursor=not-base64-json",
      headers: { cookie: cookieHeader },
    });
    expect(badCursorRes.statusCode).toBe(400);
  });
});
