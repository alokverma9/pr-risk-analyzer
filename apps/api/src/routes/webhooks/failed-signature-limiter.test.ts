import { afterEach, describe, expect, it } from "vitest";
import { createLogger, ERROR_CODES, loadConfig } from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "../../app.js";
import {
  createFailedSignatureLimiter,
  FAILED_SIGNATURE_MAX_ATTEMPTS,
  FAILED_SIGNATURE_WINDOW_MS,
} from "./failed-signature-limiter.js";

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

describe("failed-signature webhook throttle", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("allows up to 20 invalid-signature responses per IP per minute, then returns 429", async () => {
    let nowMs = 1_700_000_000_000;
    const limiter = createFailedSignatureLimiter({ now: () => nowMs });
    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
      failedSignatureLimiter: limiter,
      now: () => new Date(nowMs),
    });
    apps.push(app);

    const payload = JSON.stringify({ zen: "Keep it logically awesome." });

    for (let i = 0; i < FAILED_SIGNATURE_MAX_ATTEMPTS; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/webhooks/github",
        headers: {
          "content-type": "application/json",
          "x-github-event": "ping",
          "x-github-delivery": `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
        },
        payload,
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: ERROR_CODES.INVALID_SIGNATURE });
    }

    const throttled = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": "00000000-0000-4000-8000-000000000099",
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      payload,
    });
    expect(throttled.statusCode).toBe(429);
    expect(throttled.headers["retry-after"]).toBeDefined();
    expect(throttled.json()).toMatchObject({
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
    });

    // Window resets after 60 seconds.
    nowMs += FAILED_SIGNATURE_WINDOW_MS + 1;
    const afterReset = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": "00000000-0000-4000-8000-000000000100",
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      payload,
    });
    expect(afterReset.statusCode).toBe(401);
  });
});
