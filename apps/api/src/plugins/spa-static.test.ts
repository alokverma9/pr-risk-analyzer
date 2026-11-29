import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, loadConfig } from "@pra/shared";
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

describe("SPA static serving, strict CSP, and no CORS", () => {
  const apps: AppFastifyInstance[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves SPA fallback with strict CSP and no CORS headers, while /api/* 404s stay JSON", async () => {
    const distDir = mkdtempSync(path.join(tmpdir(), "pra-spa-test-"));
    tempDirs.push(distDir);
    writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body>SPA</body></html>");

    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
      dashboardDistDir: distDir,
    });
    apps.push(app);

    const spaRes = await app.inject({
      method: "GET",
      url: "/repos/12345",
      headers: { origin: "https://evil.example" },
    });

    expect(spaRes.statusCode).toBe(200);
    expect(spaRes.headers["content-type"]).toContain("text/html");
    expect(spaRes.body).toContain("SPA");

    const csp = String(spaRes.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(spaRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(spaRes.headers["strict-transport-security"]).toContain("max-age=");
    expect(spaRes.headers["referrer-policy"]).toBe("no-referrer");
    expect(spaRes.headers["access-control-allow-origin"]).toBeUndefined();

    const apiMissingRes = await app.inject({
      method: "GET",
      url: "/api/v1/does-not-exist",
    });
    expect(apiMissingRes.statusCode).toBe(404);
    expect(apiMissingRes.json()).toMatchObject({ code: "not_found" });
  });
});
