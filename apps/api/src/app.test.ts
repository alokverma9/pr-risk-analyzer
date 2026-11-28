import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createLogger,
  ERROR_CODES,
  loadConfig,
  PROBLEM_TYPE_BASE_URL,
  RateLimitedError,
  ValidationError,
} from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "./app.js";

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
    METRICS_TOKEN: "test-metrics-token",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
  });
}

describe("API skeleton", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  function createTestApp(): AppFastifyInstance {
    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
    });
    apps.push(app);
    return app;
  }

  it("returns 200 ok for GET /healthz", async () => {
    const app = createTestApp();
    const res = await app.inject({ method: "GET", url: "/healthz" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("returns problem+json 404 for unknown routes with requestId", async () => {
    const app = createTestApp();
    const res = await app.inject({
      method: "GET",
      url: "/does-not-exist",
      headers: { "x-request-id": "req-missing-404" },
    });

    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json()).toEqual({
      type: `${PROBLEM_TYPE_BASE_URL}#${ERROR_CODES.NOT_FOUND}`,
      title: "Route not found",
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
      requestId: "req-missing-404",
    });
  });

  it("hides internal error messages and stack traces on unexpected errors", async () => {
    const logChunks: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        logChunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
        callback();
      },
    });

    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "error", destination }),
    });
    apps.push(app);

    app.get("/boom", () => {
      throw new Error("SELECT * FROM secrets WHERE token = 'internal-leak-path'");
    });

    const res = await app.inject({
      method: "GET",
      url: "/boom",
      headers: { "x-request-id": "req-boom-500" },
    });

    expect(res.statusCode).toBe(500);
    expect(res.headers["content-type"]).toContain("application/problem+json");

    const body = res.json<Record<string, unknown>>();
    expect(body).toEqual({
      type: `${PROBLEM_TYPE_BASE_URL}#${ERROR_CODES.INTERNAL_ERROR}`,
      title: "Internal server error",
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      requestId: "req-boom-500",
    });

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("SELECT * FROM");
    expect(serialized).not.toContain("internal-leak-path");
    expect(serialized).not.toContain("stack");
    expect(logChunks.join("")).toContain("req-boom-500");
  });

  it("maps AppError subclasses and zod validation errors to problem+json", async () => {
    const app = createTestApp();

    app.get("/validation-error", () => {
      throw new ValidationError("Bad payload", { detail: "missing title" });
    });
    app.get("/rate-limited", () => {
      throw new RateLimitedError("Too many requests", { retryAfterSeconds: 42 });
    });
    app.post(
      "/typed",
      {
        schema: {
          body: z.object({ count: z.number().int().positive() }),
        },
      },
      () => ({ ok: true }),
    );

    const validationRes = await app.inject({ method: "GET", url: "/validation-error" });
    expect(validationRes.statusCode).toBe(400);
    expect(validationRes.headers["content-type"]).toContain("application/problem+json");
    expect(validationRes.json()).toMatchObject({
      status: 400,
      code: ERROR_CODES.INVALID_PAYLOAD,
      detail: "missing title",
    });

    const rateRes = await app.inject({ method: "GET", url: "/rate-limited" });
    expect(rateRes.statusCode).toBe(429);
    expect(rateRes.headers["retry-after"]).toBe("42");
    expect(rateRes.json()).toMatchObject({
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
    });

    const schemaRes = await app.inject({
      method: "POST",
      url: "/typed",
      payload: { count: -1 },
    });
    expect(schemaRes.statusCode).toBe(400);
    expect(schemaRes.headers["content-type"]).toContain("application/problem+json");
    expect(schemaRes.json()).toMatchObject({
      status: 400,
      code: ERROR_CODES.INVALID_PAYLOAD,
    });
  });
});
