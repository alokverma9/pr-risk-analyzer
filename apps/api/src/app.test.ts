import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createLogger,
  ERROR_CODES,
  loadConfig,
  PROBLEM_TYPE_BASE_URL,
  RateLimitedError,
  UpstreamError,
  ValidationError,
  WEBHOOK_BODY_LIMIT_BYTES,
} from "@pra/shared";
import { type AppFastifyInstance, buildApp, type ReadinessChecks } from "./app.js";
import { loadWebhookFixtureRaw, signPayload } from "./test/webhook-helpers.js";

const PEM_KIND = "RSA PRIVATE KEY";
const TEST_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-api-key-body",
  `-----END ${PEM_KIND}-----`,
].join("\n");

const TEST_WEBHOOK_SECRET = "test-webhook-secret";
const TEST_PREVIOUS_SECRET = "test-previous-webhook-secret";

function makeTestConfig(overrides?: { GITHUB_WEBHOOK_SECRET_PREVIOUS?: string }) {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_BASE_URL: "http://localhost:3000",
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pr_risk_analyzer",
    REDIS_URL: "redis://127.0.0.1:6379",
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    ...(overrides?.GITHUB_WEBHOOK_SECRET_PREVIOUS !== undefined
      ? { GITHUB_WEBHOOK_SECRET_PREVIOUS: overrides.GITHUB_WEBHOOK_SECRET_PREVIOUS }
      : {}),
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    METRICS_TOKEN: "test-metrics-token",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
  });
}

describe("API skeleton and webhook HTTP boundary", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  function createTestApp(
    readinessChecks?: ReadinessChecks,
    overrides?: { GITHUB_WEBHOOK_SECRET_PREVIOUS?: string },
  ): AppFastifyInstance {
    const app = buildApp({
      config: makeTestConfig(overrides),
      logger: createLogger({ level: "silent" }),
      readinessChecks,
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

  it("returns 200 ready for GET /readyz when postgres and redis checks succeed", async () => {
    const app = createTestApp({
      postgres: async () => Promise.resolve(),
      redis: async () => Promise.resolve(),
    });
    const res = await app.inject({ method: "GET", url: "/readyz" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: "ready",
      checks: { postgres: "ok", redis: "ok" },
    });
  });

  it("returns 503 not_ready for GET /readyz when postgres or redis check fails or is unconfigured", async () => {
    const unconfiguredApp = createTestApp();
    const unconfiguredRes = await unconfiguredApp.inject({ method: "GET", url: "/readyz" });
    expect(unconfiguredRes.statusCode).toBe(503);
    expect(unconfiguredRes.json()).toEqual({
      status: "not_ready",
      checks: { postgres: "error", redis: "error" },
    });

    const failingPgApp = createTestApp({
      postgres: async () => Promise.reject(new Error("ECONNREFUSED 127.0.0.1:5432")),
      redis: async () => Promise.resolve(),
    });
    const failingPgRes = await failingPgApp.inject({ method: "GET", url: "/readyz" });
    expect(failingPgRes.statusCode).toBe(503);
    expect(failingPgRes.json()).toEqual({
      status: "not_ready",
      checks: { postgres: "error", redis: "ok" },
    });

    const failingRedisApp = createTestApp({
      postgres: async () => Promise.resolve(),
      redis: async () => Promise.reject(new Error("ECONNREFUSED 127.0.0.1:6379")),
    });
    const failingRedisRes = await failingRedisApp.inject({ method: "GET", url: "/readyz" });
    expect(failingRedisRes.statusCode).toBe(503);
    expect(failingRedisRes.json()).toEqual({
      status: "not_ready",
      checks: { postgres: "ok", redis: "error" },
    });
  });

  it("returns problem+json 404 for unknown routes with requestId", async () => {
    const app = createTestApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/does-not-exist",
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

  it("maps 5xx AppError, response serialization errors, and Fastify 4xx errors to problem+json", async () => {
    const app = createTestApp();

    app.get("/upstream-down", () => {
      throw new UpstreamError("Redis connection failed");
    });
    app.get(
      "/bad-response",
      {
        schema: {
          response: {
            200: z.object({ requiredField: z.string() }),
          },
        },
      },
      () => ({ wrongField: 123 }),
    );
    app.post("/echo", { bodyLimit: 16 }, () => ({ ok: true }));
    app.get("/fastify-rate-limit", () => {
      const error = new Error("Too many") as Error & { statusCode: number };
      error.statusCode = 429;
      throw error;
    });

    const upstreamRes = await app.inject({ method: "GET", url: "/upstream-down" });
    expect(upstreamRes.statusCode).toBe(503);
    expect(upstreamRes.json()).toMatchObject({
      status: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });

    const serializationRes = await app.inject({ method: "GET", url: "/bad-response" });
    expect(serializationRes.statusCode).toBe(500);
    expect(serializationRes.json()).toMatchObject({
      status: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
    });

    const malformedJsonRes = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "{not-valid-json",
    });
    expect(malformedJsonRes.statusCode).toBe(400);
    expect(malformedJsonRes.json()).toMatchObject({
      status: 400,
      code: ERROR_CODES.INVALID_PAYLOAD,
    });

    const unsupportedTypeRes = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/xml" },
      payload: "<xml/>",
    });
    expect(unsupportedTypeRes.statusCode).toBe(415);
    expect(unsupportedTypeRes.json()).toMatchObject({
      status: 415,
      code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
    });

    const tooLargeRes = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ data: "x".repeat(64) }),
    });
    expect(tooLargeRes.statusCode).toBe(413);
    expect(tooLargeRes.json()).toMatchObject({
      status: 413,
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    });

    const rateRes = await app.inject({ method: "GET", url: "/fastify-rate-limit" });
    expect(rateRes.statusCode).toBe(429);
    expect(rateRes.json()).toMatchObject({
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
    });
  });

  it("enforces content-type, required headers, signature over raw body, and ping on POST /webhooks/github", async () => {
    const app = createTestApp(undefined, {
      GITHUB_WEBHOOK_SECRET_PREVIOUS: TEST_PREVIOUS_SECRET,
    });
    const pingRaw = loadWebhookFixtureRaw("ping.json");

    // 415 on missing or non-JSON Content-Type
    const missingCt = await app.inject({
      method: "POST",
      url: "/webhooks/github",
    });
    expect(missingCt.statusCode).toBe(415);
    expect(missingCt.json()).toMatchObject({ code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE });

    const textCt = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: { "content-type": "text/plain" },
      payload: pingRaw,
    });
    expect(textCt.statusCode).toBe(415);

    // 413 on oversize body (> 5 MB)
    const oversized = Buffer.alloc(WEBHOOK_BODY_LIMIT_BYTES + 1, "a");
    const oversizeRes = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": signPayload(oversized, TEST_WEBHOOK_SECRET),
      },
      payload: oversized,
    });
    expect(oversizeRes.statusCode).toBe(413);
    expect(oversizeRes.json()).toMatchObject({ code: ERROR_CODES.PAYLOAD_TOO_LARGE });

    // 400 missing_header for absent X-GitHub-Event or X-GitHub-Delivery
    const missingEvent = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": signPayload(pingRaw, TEST_WEBHOOK_SECRET),
      },
      payload: pingRaw,
    });
    expect(missingEvent.statusCode).toBe(400);
    expect(missingEvent.json()).toMatchObject({ code: ERROR_CODES.MISSING_HEADER });

    const missingDelivery = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-hub-signature-256": signPayload(pingRaw, TEST_WEBHOOK_SECRET),
      },
      payload: pingRaw,
    });
    expect(missingDelivery.statusCode).toBe(400);
    expect(missingDelivery.json()).toMatchObject({ code: ERROR_CODES.MISSING_HEADER });

    // 401 invalid_signature when signature header is absent or tampered, even on malformed JSON
    const emptyBodySigned = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "content-length": "0",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": signPayload(Buffer.alloc(0), TEST_WEBHOOK_SECRET),
      },
    });
    expect(emptyBodySigned.statusCode).toBe(400);
    expect(emptyBodySigned.json()).toMatchObject({ code: ERROR_CODES.INVALID_PAYLOAD });

    const malformedBody = Buffer.from("{bad-json", "utf8");
    const missingSig = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
      },
      payload: malformedBody,
    });
    expect(missingSig.statusCode).toBe(401);
    expect(missingSig.json()).toMatchObject({ code: ERROR_CODES.INVALID_SIGNATURE });

    // Signed malformed JSON -> passes signature, fails JSON parse with 400
    const signedMalformed = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": signPayload(malformedBody, TEST_WEBHOOK_SECRET),
      },
      payload: malformedBody,
    });
    expect(signedMalformed.statusCode).toBe(400);
    expect(signedMalformed.json()).toMatchObject({ code: ERROR_CODES.INVALID_PAYLOAD });

    // Signed valid ping with previous rotated secret -> 200 pong
    const pongRes = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": signPayload(pingRaw, TEST_PREVIOUS_SECRET),
      },
      payload: pingRaw,
    });
    expect(pongRes.statusCode).toBe(200);
    expect(pongRes.json()).toEqual({ status: "pong" });
  });

  it("returns 503 when db or queue is not configured for non-ping webhook events", async () => {
    const app = createTestApp();
    const prRaw = loadWebhookFixtureRaw("pull_request.opened.json");
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": signPayload(prRaw, TEST_WEBHOOK_SECRET),
      },
      payload: prRaw,
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: ERROR_CODES.SERVICE_UNAVAILABLE });
  });

  it("never leaks seeded canary secrets in API logs across normal, auth, and error paths", async () => {
    const webhookCanary = "CANARY_WEBHOOK_SECRET_9911";
    const clientCanary = "CANARY_CLIENT_SECRET_9922";
    const metricsCanary = "CANARY_METRICS_TOKEN_9933";
    const anthropicCanary = "CANARY_ANTHROPIC_KEY_9944";
    const sessionCanary = "CANARY_SESSION_COOKIE_9955";
    const bearerCanary = "CANARY_BEARER_HEADER_9966";
    const canaries = [
      webhookCanary,
      clientCanary,
      metricsCanary,
      anthropicCanary,
      sessionCanary,
      bearerCanary,
    ];
    const logChunks: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        logChunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
        callback();
      },
    });

    const config = loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "info",
      PUBLIC_BASE_URL: "http://localhost:3000",
      DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pr_risk_analyzer",
      REDIS_URL: "redis://127.0.0.1:6379",
      GITHUB_APP_ID: "123456",
      GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
      GITHUB_WEBHOOK_SECRET: webhookCanary,
      GITHUB_CLIENT_ID: "Iv1.testclientid",
      GITHUB_CLIENT_SECRET: clientCanary,
      METRICS_TOKEN: metricsCanary,
      ANTHROPIC_API_KEY: anthropicCanary,
    });

    const app = buildApp({
      config,
      logger: createLogger({ level: "info", destination }),
    });
    apps.push(app);

    await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${bearerCanary}` },
    });
    await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: `__Host-session=${sessionCanary}` },
    });
    await app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": randomUUID(),
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      payload: loadWebhookFixtureRaw("ping.json"),
    });

    const serializedLogs = logChunks.join("");
    expect(serializedLogs.length).toBeGreaterThan(0);
    for (const canary of canaries) {
      expect(serializedLogs).not.toContain(canary);
    }
  });
});
