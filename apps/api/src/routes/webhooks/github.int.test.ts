import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Database } from "@pra/db";
import {
  closeRedisConnection,
  createPrAnalysisQueue,
  createProducerRedisConnection,
  parsePrAnalysisJob,
  pingRedis,
  type PrAnalysisQueue,
} from "@pra/queue";
import { createLogger, ERROR_CODES, loadConfig, WEBHOOK_BODY_LIMIT_BYTES } from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "../../app.js";
import { loadWebhookFixtureRaw, signPayload } from "../../test/webhook-helpers.js";

const DB_PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/db",
);

const TEST_SECRET = "integration-webhook-secret";
const TEST_PREVIOUS_SECRET = "integration-previous-secret";

const PEM_KIND = "RSA PRIVATE KEY";
const TEST_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-api-key-body",
  `-----END ${PEM_KIND}-----`,
].join("\n");

function makeConfig(
  databaseUrl: string,
  redisUrl: string,
  previousSecret?: string,
  currentSecret: string = TEST_SECRET,
) {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_BASE_URL: "http://localhost:3000",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: currentSecret,
    ...(previousSecret !== undefined ? { GITHUB_WEBHOOK_SECRET_PREVIOUS: previousSecret } : {}),
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    METRICS_TOKEN: "test-metrics-token",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
  });
}

describe("POST /webhooks/github integration (Postgres + Redis)", () => {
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

  function createApp(options?: {
    secret?: string;
    previousSecret?: string;
    queueOverride?: PrAnalysisQueue;
    redisCheckOverride?: () => Promise<void>;
    logDestination?: Writable;
    logLevel?: "warn" | "info" | "silent";
  }): AppFastifyInstance {
    const app = buildApp({
      config: makeConfig(pgUri, redisUri, options?.previousSecret, options?.secret),
      logger: createLogger({
        level: options?.logLevel ?? "silent",
        ...(options?.logDestination !== undefined ? { destination: options.logDestination } : {}),
      }),
      db: db.client,
      queue: options?.queueOverride ?? queue,
      readinessChecks: {
        postgres: () => db.ping(),
        redis: options?.redisCheckOverride ?? (() => pingRedis(redisConn)),
      },
    });
    openApps.push(app);
    return app;
  }

  async function postWebhook(
    app: AppFastifyInstance,
    params: {
      event: string;
      rawBody: Buffer;
      deliveryId?: string;
      signature?: string | undefined;
      secret?: string;
      contentType?: string;
    },
  ) {
    const headers: Record<string, string> = {
      "content-type": params.contentType ?? "application/json",
      "x-github-event": params.event,
      "x-github-delivery": params.deliveryId ?? randomUUID(),
    };

    if (params.signature !== undefined) {
      headers["x-hub-signature-256"] = params.signature;
    } else if (!("signature" in params)) {
      headers["x-hub-signature-256"] = signPayload(params.rawBody, params.secret ?? TEST_SECRET);
    }

    return app.inject({
      method: "POST",
      url: "/webhooks/github",
      headers,
      payload: params.rawBody,
    });
  }

  it("reports ready on /readyz when Postgres and Redis are healthy, and 503 when Redis fails", async () => {
    const healthyApp = createApp();
    const okRes = await healthyApp.inject({ method: "GET", url: "/readyz" });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({
      status: "ready",
      checks: { postgres: "ok", redis: "ok" },
    });

    const deadRedis = createProducerRedisConnection({ REDIS_URL: "redis://127.0.0.1:1" });
    try {
      const degradedApp = createApp({
        redisCheckOverride: () => pingRedis(deadRedis, 200),
      });
      const failRes = await degradedApp.inject({ method: "GET", url: "/readyz" });
      expect(failRes.statusCode).toBe(503);
      expect(failRes.json()).toEqual({
        status: "not_ready",
        checks: { postgres: "ok", redis: "error" },
      });
    } finally {
      deadRedis.disconnect();
    }
  });

  it("rejects invalid, missing, malformed, and tampered signatures with 401 and writes zero DB rows", async () => {
    const logs: string[] = [];
    const logStream = new Writable({
      write(chunk: Buffer | string, _enc, cb) {
        logs.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
        cb();
      },
    });
    const app = createApp({ logDestination: logStream, logLevel: "warn" });

    const openedRaw = loadWebhookFixtureRaw("pull_request.opened.json");
    const tampered = Buffer.from(openedRaw);
    const lastBrace = tampered.lastIndexOf("}");
    tampered[lastBrace - 1] = 0x20; // modify one byte before closing brace
    const reserialized = Buffer.from(
      JSON.stringify(JSON.parse(openedRaw.toString("utf8"))),
      "utf8",
    );
    const validSig = signPayload(openedRaw, TEST_SECRET);

    const cases: Array<{ signature: string | undefined; body: Buffer }> = [
      { signature: undefined, body: openedRaw },
      { signature: "", body: openedRaw },
      { signature: validSig.replace("sha256=", ""), body: openedRaw },
      { signature: "sha256=deadbeef", body: openedRaw },
      { signature: `sha256=${validSig.slice(7).toUpperCase()}`, body: openedRaw },
      { signature: validSig, body: tampered },
      { signature: validSig, body: reserialized },
    ];

    for (const testCase of cases) {
      const res = await postWebhook(app, {
        event: "pull_request",
        rawBody: testCase.body,
        signature: testCase.signature,
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: ERROR_CODES.INVALID_SIGNATURE });
    }

    expect(await db.client.webhookDelivery.count()).toBe(0);
    expect(await db.client.analysisRun.count()).toBe(0);
    expect(await queue.getWaitingCount()).toBe(0);
    expect(logs.join("")).toContain("webhook.signature_invalid");
    expect(logs.join("")).not.toContain("Refactor invoice retry backoff");
  });

  it("accepts rotated previous secret and rejects unknown secret", async () => {
    const app = createApp({ previousSecret: TEST_PREVIOUS_SECRET });
    const raw = loadWebhookFixtureRaw("pull_request.opened.json");

    const unknownRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: raw,
      secret: "completely-wrong-secret",
    });
    expect(unknownRes.statusCode).toBe(401);

    const rotatedRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: raw,
      secret: TEST_PREVIOUS_SECRET,
    });
    expect(rotatedRes.statusCode).toBe(202);
    const rotatedBody = rotatedRes.json<{ status: string; runId?: string }>();
    expect(rotatedBody.status).toBe("accepted");
    expect(rotatedBody.runId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("supports full webhook secret rotation lifecycle (old -> dual current/previous -> new only)", async () => {
    const oldSecret = "webhook-secret-v1";
    const newSecret = "webhook-secret-v2";
    const raw = loadWebhookFixtureRaw("pull_request.opened.json");

    // Step 1: Only oldSecret configured.
    const appV1 = createApp({ secret: oldSecret });
    expect(
      (await postWebhook(appV1, { event: "pull_request", rawBody: raw, secret: oldSecret }))
        .statusCode,
    ).toBe(202);
    expect(
      (await postWebhook(appV1, { event: "pull_request", rawBody: raw, secret: newSecret }))
        .statusCode,
    ).toBe(401);

    // Step 2: Rotate to newSecret with oldSecret as previous.
    const appDual = createApp({ secret: newSecret, previousSecret: oldSecret });
    expect(
      (await postWebhook(appDual, { event: "pull_request", rawBody: raw, secret: oldSecret }))
        .statusCode,
    ).toBe(202);
    expect(
      (await postWebhook(appDual, { event: "pull_request", rawBody: raw, secret: newSecret }))
        .statusCode,
    ).toBe(202);
    expect(
      (await postWebhook(appDual, { event: "pull_request", rawBody: raw, secret: "unknown" }))
        .statusCode,
    ).toBe(401);

    // Step 3: Retire oldSecret; only newSecret accepted.
    const appV2 = createApp({ secret: newSecret });
    expect(
      (await postWebhook(appV2, { event: "pull_request", rawBody: raw, secret: newSecret }))
        .statusCode,
    ).toBe(202);
    expect(
      (await postWebhook(appV2, { event: "pull_request", rawBody: raw, secret: oldSecret }))
        .statusCode,
    ).toBe(401);
  });

  it("enforces body limit (413), content-type (415), UUID delivery id, and payload schema (400)", async () => {
    const app = createApp();

    const oversized = Buffer.alloc(WEBHOOK_BODY_LIMIT_BYTES + 1, "x");
    const res413 = await postWebhook(app, { event: "pull_request", rawBody: oversized });
    expect(res413.statusCode).toBe(413);

    const raw = loadWebhookFixtureRaw("ping.json");
    const res415 = await postWebhook(app, {
      event: "ping",
      rawBody: raw,
      contentType: "text/plain",
    });
    expect(res415.statusCode).toBe(415);

    const badDeliveryRes = await postWebhook(app, {
      event: "ping",
      rawBody: raw,
      deliveryId: "not-a-uuid",
    });
    expect(badDeliveryRes.statusCode).toBe(400);
    expect(badDeliveryRes.json()).toMatchObject({ code: ERROR_CODES.INVALID_PAYLOAD });

    const invalidPrPayload = Buffer.from(JSON.stringify({ action: "opened" }), "utf8");
    const badPrRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: invalidPrPayload,
    });
    expect(badPrRes.statusCode).toBe(400);
    expect(badPrRes.json()).toMatchObject({ code: ERROR_CODES.INVALID_PAYLOAD });

    const nullJson = Buffer.from("null", "utf8");
    const nullRes = await postWebhook(app, { event: "ping", rawBody: nullJson });
    expect(nullRes.statusCode).toBe(400);
  });

  it("creates 1 delivery, 1 run, and 1 BullMQ job for pull_request.opened and deduplicates sequential deliveries", async () => {
    const app = createApp();
    const raw = loadWebhookFixtureRaw("pull_request.opened.json");
    const deliveryId = randomUUID();

    const firstRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: raw,
      deliveryId,
    });
    expect(firstRes.statusCode).toBe(202);
    const firstBody = firstRes.json<{ status: string; runId: string }>();
    expect(firstBody.status).toBe("accepted");
    expect(firstBody.runId).toMatch(/^[0-9a-f-]{36}$/);

    const secondRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: raw,
      deliveryId,
    });
    expect(secondRes.statusCode).toBe(202);
    expect(secondRes.json()).toEqual({ status: "duplicate" });

    expect(await db.client.webhookDelivery.count()).toBe(1);
    const delivery = await db.client.webhookDelivery.findUniqueOrThrow({ where: { deliveryId } });
    expect(delivery.status).toBe("enqueued");
    expect(delivery.processedAt).not.toBeNull();

    expect(await db.client.analysisRun.count()).toBe(1);
    const run = await db.client.analysisRun.findUniqueOrThrow({ where: { id: firstBody.runId } });
    expect(run.status).toBe("queued");
    expect(run.enqueuedAt).not.toBeNull();

    const job = await queue.getJob(firstBody.runId);
    expect(job).toBeDefined();
    expect(job?.id).toBe(firstBody.runId);
    expect(parsePrAnalysisJob(job?.data)).toEqual({ runId: firstBody.runId });
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it("handles 50 concurrent identical deliveries with exactly 1 run and 1 BullMQ job", async () => {
    const app = createApp();
    const raw = loadWebhookFixtureRaw("pull_request.opened.json");
    const deliveryId = randomUUID();
    const signature = signPayload(raw, TEST_SECRET);

    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        postWebhook(app, {
          event: "pull_request",
          rawBody: raw,
          deliveryId,
          signature,
        }),
      ),
    );

    const statuses = responses.map((r) => r.statusCode);
    expect(statuses.every((s) => s === 202)).toBe(true);

    const bodies = responses.map((r) => r.json<{ status: string; runId?: string }>());
    const accepted = bodies.filter((b) => b.status === "accepted");
    const duplicates = bodies.filter((b) => b.status === "duplicate");

    expect(accepted).toHaveLength(1);
    expect(duplicates).toHaveLength(49);
    expect(await db.client.webhookDelivery.count()).toBe(1);
    expect(await db.client.analysisRun.count()).toBe(1);
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it("supersedes older runs on synchronize and handles reopened, draft, ready_for_review, closed, and ignored events", async () => {
    const app = createApp();

    // 1. opened -> run1
    const openedRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: loadWebhookFixtureRaw("pull_request.opened.json"),
    });
    const run1Id = openedRes.json<{ runId: string }>().runId;

    // 2. synchronize -> supersedes run1, creates run2
    const syncRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: loadWebhookFixtureRaw("pull_request.synchronize.json"),
    });
    expect(syncRes.statusCode).toBe(202);
    const run2Id = syncRes.json<{ runId: string }>().runId;
    expect(run2Id).not.toBe(run1Id);

    const run1AfterSync = await db.client.analysisRun.findUniqueOrThrow({ where: { id: run1Id } });
    expect(run1AfterSync.status).toBe("superseded");

    // 3. unhandled PR action (labeled) -> 202 ignored, no new run
    const openedObj = JSON.parse(
      loadWebhookFixtureRaw("pull_request.opened.json").toString("utf8"),
    ) as Record<string, unknown>;
    const labeledRaw = Buffer.from(JSON.stringify({ ...openedObj, action: "labeled" }), "utf8");
    const labeledRes = await postWebhook(app, { event: "pull_request", rawBody: labeledRaw });
    expect(labeledRes.statusCode).toBe(202);
    expect(labeledRes.json()).toEqual({ status: "ignored", reason: "action_not_handled" });
    expect(await db.client.analysisRun.count()).toBe(2);

    // 4. draft PR -> ignored, no run; then ready_for_review -> accepted, creates run3
    const draftRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: loadWebhookFixtureRaw("pull_request.draft.json"),
    });
    expect(draftRes.statusCode).toBe(202);
    expect(draftRes.json()).toEqual({ status: "ignored", reason: "draft_pr" });
    expect(await db.client.analysisRun.count()).toBe(2);

    const draftObj = JSON.parse(
      loadWebhookFixtureRaw("pull_request.draft.json").toString("utf8"),
    ) as {
      pull_request: Record<string, unknown>;
      [key: string]: unknown;
    };
    const readyRaw = Buffer.from(
      JSON.stringify({
        ...draftObj,
        action: "ready_for_review",
        pull_request: { ...draftObj.pull_request, draft: false },
      }),
      "utf8",
    );
    const readyRes = await postWebhook(app, { event: "pull_request", rawBody: readyRaw });
    expect(readyRes.statusCode).toBe(202);
    const readyBody = readyRes.json<{ status: string; runId?: string }>();
    expect(readyBody.status).toBe("accepted");
    expect(readyBody.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await db.client.analysisRun.count()).toBe(3);

    // 5. closed (merged) -> PR updated to merged, queued run2 superseded
    const closedRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: loadWebhookFixtureRaw("pull_request.closed.json"),
    });
    expect(closedRes.statusCode).toBe(202);
    expect(closedRes.json()).toEqual({ status: "ignored", reason: "action_not_handled" });

    const run2AfterClose = await db.client.analysisRun.findUniqueOrThrow({ where: { id: run2Id } });
    expect(run2AfterClose.status).toBe("superseded");

    const pr42 = await db.client.pullRequest.findUniqueOrThrow({
      where: { repositoryId_number: { repositoryId: 60000001n, number: 42 } },
    });
    expect(pr42.state).toBe("merged");

    // 5b. closed without merge, missing owner/user -> closed state with ghost author
    const closedUnmergedRaw = Buffer.from(
      JSON.stringify({
        action: "closed",
        number: 44,
        pull_request: {
          title: "Close unmerged",
          draft: false,
          state: "closed",
          merged: false,
          user: null,
          base: { ref: "main", sha: "0".repeat(40) },
          head: { ref: "feat/unmerged", sha: "d".repeat(40) },
        },
        repository: {
          id: 60000001,
          full_name: "acme/billing-service",
          private: false,
        },
        installation: { id: 50000001 },
      }),
      "utf8",
    );
    const closedUnmergedRes = await postWebhook(app, {
      event: "pull_request",
      rawBody: closedUnmergedRaw,
    });
    expect(closedUnmergedRes.statusCode).toBe(202);
    const pr44 = await db.client.pullRequest.findUniqueOrThrow({
      where: { repositoryId_number: { repositoryId: 60000001n, number: 44 } },
    });
    expect(pr44.state).toBe("closed");
    expect(pr44.authorLogin).toBe("ghost");

    // 6. ping & unhandled event
    const pingRes = await postWebhook(app, {
      event: "ping",
      rawBody: loadWebhookFixtureRaw("ping.json"),
    });
    expect(pingRes.statusCode).toBe(200);
    expect(pingRes.json()).toEqual({ status: "pong" });

    const issueCommentRaw = Buffer.from(JSON.stringify({ action: "created" }), "utf8");
    const commentDeliveryId = randomUUID();
    const issueCommentRes = await postWebhook(app, {
      event: "issue_comment",
      rawBody: issueCommentRaw,
      deliveryId: commentDeliveryId,
    });
    expect(issueCommentRes.statusCode).toBe(202);
    expect(issueCommentRes.json()).toEqual({ status: "ignored", reason: "event_not_handled" });

    const dupCommentRes = await postWebhook(app, {
      event: "issue_comment",
      rawBody: issueCommentRaw,
      deliveryId: commentDeliveryId,
    });
    expect(dupCommentRes.statusCode).toBe(202);
    expect(dupCommentRes.json()).toEqual({ status: "duplicate" });
  });

  it("returns 503 when Redis is unavailable without leaving delivery in received, and recovers on redelivery", async () => {
    const deadRedis = createProducerRedisConnection({ REDIS_URL: "redis://127.0.0.1:1" });
    const deadQueue = createPrAnalysisQueue(deadRedis);

    try {
      const degradedApp = createApp({ queueOverride: deadQueue });
      const openedRaw = loadWebhookFixtureRaw("pull_request.opened.json");
      const deliveryId = randomUUID();

      const failRes = await postWebhook(degradedApp, {
        event: "pull_request",
        rawBody: openedRaw,
        deliveryId,
      });
      expect(failRes.statusCode).toBe(503);
      expect(failRes.json()).toMatchObject({ code: ERROR_CODES.SERVICE_UNAVAILABLE });

      const deliveryAfterFail = await db.client.webhookDelivery.findUniqueOrThrow({
        where: { deliveryId },
      });
      expect(deliveryAfterFail.status).toBe("failed");

      const runs = await db.client.analysisRun.findMany();
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe("queued");
      expect(runs[0]?.enqueuedAt).toBeNull();

      // Redeliver same deliveryId once Redis is healthy
      const healthyApp = createApp();
      const retryRes = await postWebhook(healthyApp, {
        event: "pull_request",
        rawBody: openedRaw,
        deliveryId,
      });
      expect(retryRes.statusCode).toBe(202);
      expect(retryRes.json()).toEqual({ status: "accepted", runId: runs[0]?.id });

      const deliveryAfterRetry = await db.client.webhookDelivery.findUniqueOrThrow({
        where: { deliveryId },
      });
      expect(deliveryAfterRetry.status).toBe("enqueued");
      expect(await queue.getWaitingCount()).toBe(1);
    } finally {
      deadRedis.disconnect();
      await deadQueue.close().catch(() => undefined);
    }
  });

  it("handles installation and installation_repositories lifecycle and ignores events for suspended/deleted installations", async () => {
    const app = createApp();

    // 1. installation.created -> creates installation and 2 active repos
    const createdRaw = loadWebhookFixtureRaw("installation.created.json");
    const createdRes = await postWebhook(app, { event: "installation", rawBody: createdRaw });
    expect(createdRes.statusCode).toBe(202);
    expect(createdRes.json()).toEqual({ status: "accepted" });

    // Duplicate installation delivery -> duplicate
    const dupInstallDelivery = randomUUID();
    await postWebhook(app, {
      event: "installation",
      rawBody: createdRaw,
      deliveryId: dupInstallDelivery,
    });
    const dupInstallRes = await postWebhook(app, {
      event: "installation",
      rawBody: createdRaw,
      deliveryId: dupInstallDelivery,
    });
    expect(dupInstallRes.json()).toEqual({ status: "duplicate" });

    expect(
      (await db.client.installation.findUniqueOrThrow({ where: { id: 50000001n } })).status,
    ).toBe("active");
    expect(
      (await db.client.repository.findUniqueOrThrow({ where: { id: 60000002n } })).isActive,
    ).toBe(true);

    // 2. installation_repositories.removed -> deactivates 60000002, keeps 60000001 active
    const removedRes = await postWebhook(app, {
      event: "installation_repositories",
      rawBody: loadWebhookFixtureRaw("installation_repositories.removed.json"),
    });
    expect(removedRes.statusCode).toBe(202);
    expect(removedRes.json()).toEqual({ status: "accepted" });
    expect(
      (await db.client.repository.findUniqueOrThrow({ where: { id: 60000002n } })).isActive,
    ).toBe(false);
    expect(
      (await db.client.repository.findUniqueOrThrow({ where: { id: 60000001n } })).isActive,
    ).toBe(true);

    // 3. installation_repositories.added (with default_branch) -> reactivates 60000002; duplicate & unknown action
    const addedRaw = Buffer.from(
      JSON.stringify({
        action: "added",
        installation: { id: 50000001, account: { login: "acme", type: "Organization" } },
        repositories_added: [
          {
            id: 60000002,
            full_name: "acme/web-portal",
            private: true,
            default_branch: "main",
          },
          {
            id: 60000003,
            full_name: "acme/cli-tool",
            private: false,
          },
        ],
        repositories_removed: [],
      }),
      "utf8",
    );
    const addedDeliveryId = randomUUID();
    const addedRes = await postWebhook(app, {
      event: "installation_repositories",
      rawBody: addedRaw,
      deliveryId: addedDeliveryId,
    });
    expect(addedRes.statusCode).toBe(202);
    expect(
      (await db.client.repository.findUniqueOrThrow({ where: { id: 60000002n } })).isActive,
    ).toBe(true);

    const dupRepoRes = await postWebhook(app, {
      event: "installation_repositories",
      rawBody: addedRaw,
      deliveryId: addedDeliveryId,
    });
    expect(dupRepoRes.json()).toEqual({ status: "duplicate" });

    const unknownRepoActionRaw = Buffer.from(
      JSON.stringify({
        action: "unknown_action",
        installation: { id: 50000001, account: { login: "acme", type: "Organization" } },
      }),
      "utf8",
    );
    const unknownRepoActionRes = await postWebhook(app, {
      event: "installation_repositories",
      rawBody: unknownRepoActionRaw,
    });
    expect(unknownRepoActionRes.json()).toEqual({
      status: "ignored",
      reason: "action_not_handled",
    });

    const unknownInstallActionRaw = Buffer.from(
      JSON.stringify({
        action: "new_permissions_accepted",
        installation: { id: 50000001, account: { login: "acme", type: "Organization" } },
      }),
      "utf8",
    );
    const unknownInstallActionRes = await postWebhook(app, {
      event: "installation",
      rawBody: unknownInstallActionRaw,
    });
    expect(unknownInstallActionRes.json()).toEqual({
      status: "ignored",
      reason: "action_not_handled",
    });

    // 4. installation.suspend -> PR events ignored; unsuspend -> PR events accepted
    const suspendRaw = Buffer.from(
      JSON.stringify({
        action: "suspend",
        installation: { id: 50000001, account: { login: "acme", type: "Organization" } },
      }),
      "utf8",
    );
    expect((await postWebhook(app, { event: "installation", rawBody: suspendRaw })).json()).toEqual(
      { status: "accepted" },
    );

    const prDuringSuspend = await postWebhook(app, {
      event: "pull_request",
      rawBody: loadWebhookFixtureRaw("pull_request.opened.json"),
    });
    expect(prDuringSuspend.statusCode).toBe(202);
    expect(prDuringSuspend.json()).toEqual({ status: "ignored", reason: "installation_inactive" });
    expect(await db.client.analysisRun.count()).toBe(0);

    const unsuspendRaw = Buffer.from(
      JSON.stringify({
        action: "unsuspend",
        installation: { id: 50000001, account: { login: "acme", type: "Organization" } },
      }),
      "utf8",
    );
    expect(
      (await postWebhook(app, { event: "installation", rawBody: unsuspendRaw })).json(),
    ).toEqual({ status: "accepted" });

    // 5. installation.deleted -> marks deleted, deactivates repos, ignores subsequent PR and repo events
    const deletedRaw = Buffer.from(
      JSON.stringify({
        action: "deleted",
        installation: { id: 50000001, account: { login: "acme", type: "Organization" } },
      }),
      "utf8",
    );
    expect((await postWebhook(app, { event: "installation", rawBody: deletedRaw })).json()).toEqual(
      { status: "accepted" },
    );
    expect(
      (await db.client.installation.findUniqueOrThrow({ where: { id: 50000001n } })).status,
    ).toBe("deleted");
    expect(
      (await db.client.repository.findUniqueOrThrow({ where: { id: 60000001n } })).isActive,
    ).toBe(false);

    const prAfterDelete = await postWebhook(app, {
      event: "pull_request",
      rawBody: loadWebhookFixtureRaw("pull_request.opened.json"),
    });
    expect(prAfterDelete.json()).toEqual({ status: "ignored", reason: "installation_inactive" });

    const repoAfterDelete = await postWebhook(app, {
      event: "installation_repositories",
      rawBody: addedRaw,
    });
    expect(repoAfterDelete.json()).toEqual({ status: "ignored", reason: "installation_inactive" });
    expect(await db.client.analysisRun.count()).toBe(0);
  });
});
