import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@pra/db";
import {
  closeRedisConnection,
  createPrAnalysisQueue,
  createProducerRedisConnection,
  pingRedis,
  type PrAnalysisQueue,
} from "@pra/queue";
import { createLogger, loadConfig } from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "../../app.js";
import { loadWebhookFixtureRaw, signPayload } from "../../test/webhook-helpers.js";

const DB_PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/db",
);

const TEST_SECRET = "fuzz-webhook-secret";
const PEM_KIND = "RSA PRIVATE KEY";
const TEST_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-api-key-body",
  `-----END ${PEM_KIND}-----`,
].join("\n");

function makeConfig(databaseUrl: string, redisUrl: string) {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_BASE_URL: "http://localhost:3000",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: TEST_SECRET,
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    METRICS_TOKEN: "test-metrics-token",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
  });
}

function buildPrPayloadWithSha(baseRaw: Buffer, headSha: string): Buffer {
  const parsed = JSON.parse(baseRaw.toString("utf8")) as {
    pull_request: { head: { sha: string } };
  };
  parsed.pull_request.head.sha = headSha;
  return Buffer.from(JSON.stringify(parsed), "utf8");
}

describe("Webhook idempotency fuzz (Postgres + Redis)", () => {
  let pgContainer: StartedPostgreSqlContainer;
  let redisContainer: StartedRedisContainer;
  let db: Database;
  let pgUri: string;
  let redisUri: string;
  let redisConn: ReturnType<typeof createProducerRedisConnection>;
  let queue: PrAnalysisQueue;
  const openApps: AppFastifyInstance[] = [];

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pgUri = pgContainer.getConnectionUri();
    redisUri = redisContainer.getConnectionUrl();

    execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
      cwd: DB_PACKAGE_ROOT,
      env: { ...process.env, DATABASE_URL: pgUri },
      stdio: "pipe",
    });

    db = createDb({ DATABASE_URL: pgUri }, { maxConnections: 60 });
    redisConn = createProducerRedisConnection({ REDIS_URL: redisUri });
    queue = createPrAnalysisQueue(redisConn);
  }, 120_000);

  afterAll(async () => {
    await queue.close();
    await closeRedisConnection(redisConn);
    await db.disconnect();
    await Promise.all([redisContainer.stop(), pgContainer.stop()]);
  }, 30_000);

  beforeEach(async () => {
    await db.client.$executeRaw`
      TRUNCATE TABLE
        llm_usage,
        risk_assessments,
        impact_findings,
        analysis_runs,
        pull_requests,
        webhook_deliveries,
        repositories,
        installations
      RESTART IDENTITY CASCADE
    `;
    await queue.obliterate({ force: true });
  });

  afterEach(async () => {
    await Promise.all(openApps.splice(0).map((app) => app.close()));
  });

  function createApp(): AppFastifyInstance {
    const app = buildApp({
      config: makeConfig(pgUri, redisUri),
      logger: createLogger({ level: "silent" }),
      db: db.client,
      redis: redisConn,
      queue,
      readinessChecks: {
        postgres: () => db.ping(),
        redis: () => pingRedis(redisConn),
      },
    });
    openApps.push(app);
    return app;
  }

  it("handles 100 concurrent identical deliveries with exactly 1 delivery, 1 run, and 1 job", async () => {
    const app = createApp();
    const raw = loadWebhookFixtureRaw("pull_request.opened.json");
    const signature = signPayload(raw, TEST_SECRET);
    const deliveryId = randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 100 }, () =>
        app.inject({
          method: "POST",
          url: "/webhooks/github",
          headers: {
            "content-type": "application/json",
            "x-github-event": "pull_request",
            "x-github-delivery": deliveryId,
            "x-hub-signature-256": signature,
          },
          payload: raw,
        }),
      ),
    );

    for (const res of responses) {
      expect(res.statusCode).toBe(202);
    }

    const [deliveries, runs, jobs] = await Promise.all([
      db.client.webhookDelivery.count(),
      db.client.analysisRun.count(),
      queue.getJobs(["waiting", "active", "delayed"]),
    ]);

    expect(deliveries).toBe(1);
    expect(runs).toBe(1);
    expect(jobs).toHaveLength(1);
  }, 30_000);

  it("handles 100 concurrent distinct deliveries for the same PR/SHA and interleaved distinct SHAs", async () => {
    const app = createApp();
    const baseRaw = loadWebhookFixtureRaw("pull_request.opened.json");

    // Part A: 100 distinct delivery IDs for the exact same PR and head_sha.
    const sameSha = "a".repeat(40);
    const sameShaRaw = buildPrPayloadWithSha(baseRaw, sameSha);
    const sameShaSig = signPayload(sameShaRaw, TEST_SECRET);

    const sameShaResponses = await Promise.all(
      Array.from({ length: 100 }, () =>
        app.inject({
          method: "POST",
          url: "/webhooks/github",
          headers: {
            "content-type": "application/json",
            "x-github-event": "pull_request",
            "x-github-delivery": randomUUID(),
            "x-hub-signature-256": sameShaSig,
          },
          payload: sameShaRaw,
        }),
      ),
    );

    for (const res of sameShaResponses) {
      expect(res.statusCode).toBe(202);
    }

    expect(await db.client.webhookDelivery.count()).toBe(100);
    expect(await db.client.analysisRun.count()).toBe(1);
    expect(await queue.getJobs(["waiting", "active", "delayed"])).toHaveLength(1);

    // Part B: Interleave 5 distinct head SHAs x 10 concurrent deliveries each = 50 requests.
    const distinctShas = ["b", "c", "d", "e", "f"].map((ch) => ch.repeat(40));
    const interleavedRequests = distinctShas.flatMap((sha) => {
      const payload = buildPrPayloadWithSha(baseRaw, sha);
      const signature = signPayload(payload, TEST_SECRET);
      return Array.from({ length: 10 }, () => ({ payload, signature }));
    });

    const interleavedResponses = await Promise.all(
      interleavedRequests.map(({ payload, signature }) =>
        app.inject({
          method: "POST",
          url: "/webhooks/github",
          headers: {
            "content-type": "application/json",
            "x-github-event": "pull_request",
            "x-github-delivery": randomUUID(),
            "x-hub-signature-256": signature,
          },
          payload,
        }),
      ),
    );

    for (const res of interleavedResponses) {
      expect(res.statusCode).toBe(202);
    }

    expect(await db.client.webhookDelivery.count()).toBe(150);
    expect(await db.client.analysisRun.count()).toBe(6);
    expect(await queue.getJobs(["waiting", "active", "delayed"])).toHaveLength(6);
  }, 30_000);
});
