import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "@pra/shared";
import { seedDatabase } from "./seed.js";
import {
  createDb,
  type Database,
  deliveries,
  installations,
  pullRequests,
  repositories,
  runs,
  usage,
} from "./index.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VALID_SHA_A = "a".repeat(40);
const VALID_SHA_B = "b".repeat(40);
const VALID_SHA_C = "c".repeat(40);
const BASE_SHA = "0".repeat(40);
const SHA_256_PLACEHOLDER = "f".repeat(64);

describe("PostgreSQL schema, constraints, and repositories (integration)", () => {
  let container: StartedPostgreSqlContainer;
  let db: Database;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:17-alpine").start();
    const connectionUri = container.getConnectionUri();

    execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, DATABASE_URL: connectionUri },
      stdio: "pipe",
    });

    db = createDb({ DATABASE_URL: connectionUri }, { maxConnections: 25 });
  }, 120_000);

  afterAll(async () => {
    await db.disconnect();
    await container.stop();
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
  });

  async function seedBaseGraph(ids?: {
    installationId?: bigint;
    repositoryId?: bigint;
    prNumber?: number;
  }) {
    const installationId = ids?.installationId ?? 5_000_000_001n;
    const repositoryId = ids?.repositoryId ?? 6_000_000_001n;

    await installations.upsert(db.client, {
      id: installationId,
      accountLogin: "acme",
      accountType: "Organization",
    });

    await repositories.upsert(db.client, {
      id: repositoryId,
      installationId,
      fullName: "acme/service",
      defaultBranch: "main",
      isPrivate: true,
    });

    const pr = await pullRequests.upsert(db.client, {
      repositoryId,
      number: ids?.prNumber ?? 42,
      title: "Refactor billing pipeline",
      authorLogin: "alice",
      baseRef: "main",
      headRef: "feat/billing",
      latestHeadSha: VALID_SHA_A,
      state: "open",
      isDraft: false,
    });

    return { installationId, repositoryId, pr };
  }

  it("pings PostgreSQL cleanly and deduplicates webhook deliveries", async () => {
    await expect(db.ping()).resolves.toBeUndefined();
    const deliveryId = randomUUID();

    const first = await deliveries.insertIfAbsent(db.client, {
      deliveryId,
      event: "pull_request",
      action: "opened",
      installationId: 5_000_000_001n,
      repositoryId: 6_000_000_001n,
      payloadSha256: SHA_256_PLACEHOLDER,
      payload: { action: "opened" },
    });
    expect(first).toEqual({ inserted: true });

    const duplicate = await deliveries.insertIfAbsent(db.client, {
      deliveryId,
      event: "pull_request",
      action: "opened",
      payloadSha256: SHA_256_PLACEHOLDER,
    });
    expect(duplicate).toEqual({ inserted: false });

    const processedAt = new Date("2026-11-28T06:00:00.000Z");
    const updated = await deliveries.markStatus(db.client, {
      deliveryId,
      status: "enqueued",
      processedAt,
    });
    expect(updated?.status).toBe("enqueued");
    expect(updated?.processedAt?.toISOString()).toBe(processedAt.toISOString());

    const missing = await deliveries.markStatus(db.client, {
      deliveryId: randomUUID(),
      status: "failed",
      errorMessage: "not found",
    });
    expect(missing).toBeNull();
  });

  it("handles installation and repository upserts and deactivation", async () => {
    const inst = await installations.upsert(db.client, {
      id: 7_000_000_001n,
      accountLogin: "acme",
      accountType: "Organization",
    });
    expect(inst.status).toBe("active");

    const suspended = await installations.setStatus(db.client, {
      id: inst.id,
      status: "suspended",
    });
    expect(suspended?.status).toBe("suspended");
    expect(
      await installations.setStatus(db.client, { id: 9_999_999n, status: "deleted" }),
    ).toBeNull();

    const repo1 = await repositories.upsert(db.client, {
      id: 8_000_000_001n,
      installationId: inst.id,
      fullName: "acme/one",
      defaultBranch: "main",
      isPrivate: false,
    });
    const repo2 = await repositories.upsert(db.client, {
      id: 8_000_000_002n,
      installationId: inst.id,
      fullName: "acme/two",
      defaultBranch: "main",
      isPrivate: true,
    });

    expect(await repositories.deactivate(db.client, repo1.id)).toBe(true);
    expect(await repositories.deactivate(db.client, 9_999_999n)).toBe(false);
    expect((await repositories.findById(db.client, repo1.id))?.isActive).toBe(false);

    expect(await repositories.deactivateMany(db.client, [])).toBe(0);
    expect(await repositories.deactivateMany(db.client, [repo2.id])).toBe(1);
    expect((await repositories.findById(db.client, repo2.id))?.isActive).toBe(false);
  });

  it("enforces unique constraints and ON CONFLICT run deduplication", async () => {
    const { repositoryId, pr } = await seedBaseGraph();

    // pull_requests unique (repository_id, number) rejects direct duplicate insert
    await expect(
      db.client.pullRequest.create({
        data: {
          repositoryId,
          number: 42,
          title: "Duplicate PR",
          authorLogin: "bob",
          baseRef: "main",
          headRef: "feat/dup",
          latestHeadSha: VALID_SHA_B,
          state: "open",
          isDraft: false,
        },
      }),
    ).rejects.toThrow();

    // Concurrent createIfAbsent on (pull_request_id, head_sha) yields 1 creator and shared run id
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        runs.createIfAbsent(db.client, {
          pullRequestId: pr.id,
          repositoryId,
          headSha: VALID_SHA_A,
          baseSha: BASE_SHA,
          analyzerVersion: "0.1.0",
        }),
      ),
    );

    const createdCount = results.filter((r) => r.created).length;
    const distinctIds = new Set(results.map((r) => r.run.id));
    expect(createdCount).toBe(1);
    expect(distinctIds.size).toBe(1);
  });

  it("allows exactly one winner across 20 concurrent CAS claims", async () => {
    const { repositoryId, pr } = await seedBaseGraph();
    const { run } = await runs.createIfAbsent(db.client, {
      pullRequestId: pr.id,
      repositoryId,
      headSha: VALID_SHA_A,
      baseSha: BASE_SHA,
      analyzerVersion: "0.1.0",
    });

    const claimTime = new Date("2026-11-28T06:05:00.000Z");
    const claims = await Promise.all(
      Array.from({ length: 20 }, () => runs.claim(db.client, run.id, claimTime)),
    );

    const winners = claims.filter((item) => item !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.status).toBe("running");
    expect(winners[0]?.attempt).toBe(1);
    expect(winners[0]?.startedAt?.toISOString()).toBe(claimTime.toISOString());

    // Subsequent claim returns null
    expect(await runs.claim(db.client, run.id)).toBeNull();
  });

  it("supersedes older in-flight runs, finishes runs, and lists orphaned queued runs", async () => {
    const { repositoryId, pr } = await seedBaseGraph();

    const oldQueued = (
      await runs.createIfAbsent(db.client, {
        pullRequestId: pr.id,
        repositoryId,
        headSha: VALID_SHA_A,
        baseSha: BASE_SHA,
        analyzerVersion: "0.1.0",
      })
    ).run;

    const oldRunning = (
      await runs.createIfAbsent(db.client, {
        pullRequestId: pr.id,
        repositoryId,
        headSha: VALID_SHA_B,
        baseSha: BASE_SHA,
        analyzerVersion: "0.1.0",
      })
    ).run;
    await runs.claim(db.client, oldRunning.id);

    const latestQueued = (
      await runs.createIfAbsent(db.client, {
        pullRequestId: pr.id,
        repositoryId,
        headSha: VALID_SHA_C,
        baseSha: BASE_SHA,
        analyzerVersion: "0.1.0",
      })
    ).run;

    const supersededCount = await runs.supersedeOlder(db.client, {
      pullRequestId: pr.id,
      excludeHeadSha: VALID_SHA_C,
    });
    expect(supersededCount).toBe(2);

    const refreshedOldQueued = await db.client.analysisRun.findUniqueOrThrow({
      where: { id: oldQueued.id },
    });
    const refreshedOldRunning = await db.client.analysisRun.findUniqueOrThrow({
      where: { id: oldRunning.id },
    });
    const refreshedLatest = await db.client.analysisRun.findUniqueOrThrow({
      where: { id: latestQueued.id },
    });

    expect(refreshedOldQueued.status).toBe("superseded");
    expect(refreshedOldRunning.status).toBe("superseded");
    expect(refreshedLatest.status).toBe("queued");

    await runs.markEnqueued(db.client, latestQueued.id, new Date("2026-11-28T06:00:00.000Z"));

    // Make queued_at artificially old so listOrphanedQueued picks it up
    await db.client.analysisRun.update({
      where: { id: latestQueued.id },
      data: { queuedAt: new Date("2026-11-28T05:00:00.000Z") },
    });

    const orphaned = await runs.listOrphanedQueued(db.client, {
      olderThan: new Date("2026-11-28T05:30:00.000Z"),
    });
    expect(orphaned.map((item) => item.id)).toEqual([latestQueued.id]);

    const finished = await runs.finish(db.client, {
      runId: latestQueued.id,
      status: "succeeded",
      queueWaitMs: 320,
      durationMs: 12_400,
      stageTimings: { fetch_diff: 400 },
      commentId: 9_876_543_210n,
    });
    expect(finished?.status).toBe("succeeded");
    expect(finished?.commentId).toBe(9_876_543_210n);
  });

  it("records LLM usage and sums tokens within a time window", async () => {
    const { repositoryId, pr } = await seedBaseGraph();
    const { run } = await runs.createIfAbsent(db.client, {
      pullRequestId: pr.id,
      repositoryId,
      headSha: VALID_SHA_A,
      baseSha: BASE_SHA,
      analyzerVersion: "0.1.0",
    });

    const beforeWindow = new Date("2026-11-27T23:59:59.000Z");
    const dayStart = new Date("2026-11-28T00:00:00.000Z");

    const oldRow = await usage.record(db.client, {
      runId: run.id,
      repositoryId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempt: 1,
      inputTokens: 5_000,
      outputTokens: 500,
      costUsd: "0.022500",
      latencyMs: 1200,
      status: "ok",
    });
    await db.client.llmUsage.update({
      where: { id: oldRow.id },
      data: { createdAt: beforeWindow },
    });

    await usage.record(db.client, {
      runId: run.id,
      repositoryId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempt: 1,
      inputTokens: 1_200,
      outputTokens: 300,
      costUsd: "0.008100",
      latencyMs: 900,
      status: "invalid_output",
    });
    await usage.record(db.client, {
      runId: run.id,
      repositoryId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempt: 2,
      inputTokens: 1_400,
      outputTokens: 400,
      costUsd: "0.010200",
      latencyMs: 950,
      status: "ok",
    });

    const totals = await usage.sumTokensSince(db.client, {
      repositoryId,
      since: dayStart,
    });
    expect(totals).toEqual({
      inputTokens: 2_600,
      outputTokens: 700,
      totalTokens: 3_300,
    });
  });

  it("enforces all PostgreSQL CHECK constraints from DATABASE_SCHEMA §4", async () => {
    const { repositoryId, pr } = await seedBaseGraph();
    const { run } = await runs.createIfAbsent(db.client, {
      pullRequestId: pr.id,
      repositoryId,
      headSha: VALID_SHA_A,
      baseSha: BASE_SHA,
      analyzerVersion: "0.1.0",
    });

    // pull_requests_sha_hex
    await expect(
      pullRequests.upsert(db.client, {
        repositoryId,
        number: 99,
        title: "Bad SHA",
        authorLogin: "alice",
        baseRef: "main",
        headRef: "feat/bad-sha",
        latestHeadSha: "ZZZZ".repeat(10),
        state: "open",
        isDraft: false,
      }),
    ).rejects.toThrow();

    // analysis_runs_head_sha_hex & analysis_runs_base_sha_hex
    await expect(
      runs.createIfAbsent(db.client, {
        pullRequestId: pr.id,
        repositoryId,
        headSha: "A".repeat(40),
        baseSha: BASE_SHA,
        analyzerVersion: "0.1.0",
      }),
    ).rejects.toThrow();

    await expect(
      runs.createIfAbsent(db.client, {
        pullRequestId: pr.id,
        repositoryId,
        headSha: VALID_SHA_B,
        baseSha: "not-a-sha",
        analyzerVersion: "0.1.0",
      }),
    ).rejects.toThrow();

    // risk_assessments_score_range & risk_assessments_conf_range
    await expect(
      db.client.riskAssessment.create({
        data: {
          runId: run.id,
          score: 101,
          level: "critical",
          confidence: "0.80",
          summary: "Too high",
          categories: {},
          reasons: [],
          recommendations: [],
          promptVersion: "v1",
          schemaVersion: 1,
          model: "claude-sonnet-4-5",
        },
      }),
    ).rejects.toThrow();

    await expect(
      db.client.riskAssessment.create({
        data: {
          runId: run.id,
          score: 50,
          level: "high",
          confidence: "1.25",
          summary: "Bad confidence",
          categories: {},
          reasons: [],
          recommendations: [],
          promptVersion: "v1",
          schemaVersion: 1,
          model: "claude-sonnet-4-5",
        },
      }),
    ).rejects.toThrow();

    // risk_assessments unique run_id
    await db.client.riskAssessment.create({
      data: {
        runId: run.id,
        score: 0,
        level: "low",
        confidence: "1.00",
        summary: "Valid boundary assessment",
        categories: {},
        reasons: [],
        recommendations: [],
        promptVersion: "v1",
        schemaVersion: 1,
        model: "claude-sonnet-4-5",
      },
    });
    await expect(
      db.client.riskAssessment.create({
        data: {
          runId: run.id,
          score: 10,
          level: "low",
          confidence: "0.50",
          summary: "Duplicate run assessment",
          categories: {},
          reasons: [],
          recommendations: [],
          promptVersion: "v1",
          schemaVersion: 1,
          model: "claude-sonnet-4-5",
        },
      }),
    ).rejects.toThrow();

    // llm_usage_tokens_nonneg
    await expect(
      usage.record(db.client, {
        runId: run.id,
        repositoryId,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        promptVersion: "v1",
        attempt: 1,
        inputTokens: -1,
        outputTokens: 10,
        costUsd: "0.000000",
        latencyMs: 100,
        status: "error",
      }),
    ).rejects.toThrow();

    await expect(
      usage.record(db.client, {
        runId: run.id,
        repositoryId,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        promptVersion: "v1",
        attempt: 1,
        inputTokens: 10,
        outputTokens: -5,
        costUsd: "0.000000",
        latencyMs: 100,
        status: "error",
      }),
    ).rejects.toThrow();
  });

  it("populates realistic seed data idempotently", { timeout: 15_000 }, async () => {
    const logger = createLogger({ level: "silent" });
    const first = await seedDatabase(db, logger, new Date("2026-11-28T06:00:00.000Z"));
    expect(first.repositories).toBe(3);
    expect(first.runs).toBe(200);
    expect(first.assessments).toBeGreaterThan(100);
    expect(first.usageRecords).toBeGreaterThan(100);

    const second = await seedDatabase(db, logger, new Date("2026-11-28T06:00:00.000Z"));
    expect(second).toEqual(first);
    expect(await db.client.analysisRun.count()).toBe(200);
  });
});
