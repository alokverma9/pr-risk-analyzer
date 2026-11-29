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

function makeTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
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

const OWNED_REPO_ID = "100";
const FOREIGN_REPO_ID = "999";
const FOREIGN_RUN_ID = "22222222-2222-4222-8222-222222222222";

const V1_ROUTE_TABLE = [
  { method: "GET" as const, url: "/api/v1/me", repoScoped: false },
  { method: "GET" as const, url: "/api/v1/repositories", repoScoped: false },
  {
    method: "GET" as const,
    url: `/api/v1/repositories/${FOREIGN_REPO_ID}/summary`,
    repoScoped: true,
  },
  {
    method: "GET" as const,
    url: `/api/v1/repositories/${FOREIGN_REPO_ID}/timeseries?metric=usage&granularity=day`,
    repoScoped: true,
  },
  {
    method: "GET" as const,
    url: `/api/v1/repositories/${FOREIGN_REPO_ID}/runs`,
    repoScoped: true,
  },
  {
    method: "GET" as const,
    url: `/api/v1/runs/${FOREIGN_RUN_ID}`,
    repoScoped: true,
  },
];

describe("/api/v1 route-table authorization", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it.each(V1_ROUTE_TABLE)(
    "$method $url returns 401 when unauthenticated",
    async ({ method, url }) => {
      const sessionStore = createInMemorySessionStore();
      const app = buildApp({
        config: makeTestConfig(),
        logger: createLogger({ level: "silent" }),
        db: {} as PrismaClient,
        sessionStore,
      });
      apps.push(app);

      const res = await app.inject({ method, url });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: "unauthenticated" });
    },
  );

  it.each(V1_ROUTE_TABLE.filter((route) => route.repoScoped))(
    "$method $url returns 404 (not 403) for a foreign repository or run",
    async ({ method, url }) => {
      vi.spyOn(stats, "getRunDetail").mockResolvedValue({
        id: FOREIGN_RUN_ID,
        repositoryId: FOREIGN_REPO_ID,
        status: "succeeded",
        skipReason: null,
        attempt: 1,
        pullRequest: {
          number: 7,
          title: "Secret PR",
          url: "https://github.com/foreign/repo/pull/7",
        },
        headSha: "a".repeat(40),
        baseSha: "b".repeat(40),
        timings: { queueWaitMs: 100, durationMs: 500, stages: {} },
        assessment: null,
        impact: { truncated: false, items: [] },
        usage: [],
      });

      const sessionStore = createInMemorySessionStore();
      const sessionId = await sessionStore.create(
        {
          userId: "1",
          login: "octocat",
          avatarUrl: "https://avatars.githubusercontent.com/u/1",
          repoIds: [BigInt(OWNED_REPO_ID)],
        },
        3600,
      );

      const app = buildApp({
        config: makeTestConfig(),
        logger: createLogger({ level: "silent" }),
        db: {} as PrismaClient,
        sessionStore,
      });
      apps.push(app);

      const res = await app.inject({
        method,
        url,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionId}` },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: "not_found" });
    },
  );
});
