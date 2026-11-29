import { afterEach, describe, expect, it } from "vitest";
import { createLogger, ERROR_CODES, loadConfig } from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "../app.js";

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

describe("API rate limits (API_SPEC §6)", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("limits /auth/* to 20 req/min per IP while leaving /healthz unlimited", async () => {
    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
    });
    apps.push(app);

    for (let i = 0; i < 20; i += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/auth/github/login",
      });
      expect(res.statusCode).toBe(302);
    }

    const blocked = await app.inject({
      method: "GET",
      url: "/auth/github/login",
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(blocked.json()).toMatchObject({
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
    });

    for (let i = 0; i < 25; i += 1) {
      const healthRes = await app.inject({
        method: "GET",
        url: "/healthz",
      });
      expect(healthRes.statusCode).toBe(200);
    }
  });

  it("limits /api/v1/* to 300 req/min per session", async () => {
    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
      authenticate: (request) => {
        const cookie = request.cookies["__Host-session"] ?? "default-session";
        return Promise.resolve({
          sessionId: cookie,
          userId: "1",
          login: "alice",
          avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4",
          repoIds: [1n],
          createdAt: "2026-11-29T00:00:00.000Z",
        });
      },
    });
    apps.push(app);

    for (let i = 0; i < 300; i += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/me",
        headers: { cookie: "__Host-session=session-a" },
      });
      expect(res.statusCode).toBe(200);
    }

    const blocked = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: "__Host-session=session-a" },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
    });

    const otherSession = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: "__Host-session=session-b" },
    });
    expect(otherSession.statusCode).toBe(200);
  });

  it("uses X-Forwarded-For for IP rate limiting when TRUST_PROXY is enabled (H-04)", async () => {
    const config = loadConfig({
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
      TRUST_PROXY: "true",
    });
    const app = buildApp({
      config,
      logger: createLogger({ level: "silent" }),
    });
    apps.push(app);

    for (let i = 0; i < 20; i += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/auth/github/login",
        headers: { "x-forwarded-for": "198.51.100.10" },
      });
      expect(res.statusCode).toBe(302);
    }

    const blockedFirstIp = await app.inject({
      method: "GET",
      url: "/auth/github/login",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    expect(blockedFirstIp.statusCode).toBe(429);

    const allowedSecondIp = await app.inject({
      method: "GET",
      url: "/auth/github/login",
      headers: { "x-forwarded-for": "198.51.100.11" },
    });
    expect(allowedSecondIp.statusCode).toBe(302);
  });
});
