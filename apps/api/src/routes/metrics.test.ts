import { afterEach, describe, expect, it } from "vitest";
import { createLogger, createMetricsRegistry, loadConfig } from "@pra/shared";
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

describe("GET /metrics", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("returns 401 when bearer token is missing or invalid and 200 when valid", async () => {
    const metrics = createMetricsRegistry({ collectDefaultMetrics: false });
    metrics.webhookRequestsTotal.inc({ event: "ping", outcome: "accepted" });

    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
      metrics,
    });
    apps.push(app);

    const missingRes = await app.inject({ method: "GET", url: "/metrics" });
    expect(missingRes.statusCode).toBe(401);

    const invalidRes = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: "Bearer invalid-token" },
    });
    expect(invalidRes.statusCode).toBe(401);

    const okRes = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: "Bearer api-metrics-secret" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers["content-type"]).toContain("text/plain");
    expect(okRes.body).toContain('webhook_requests_total{event="ping",outcome="accepted"} 1');
  });
});
