import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDb,
  type Database,
  impactFindings,
  installations,
  Prisma,
  pullRequests,
  repositories,
  riskAssessments,
  stats,
  usage,
} from "../index.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE_SHA = "0".repeat(40);

function sha(ch: string): string {
  return ch.repeat(40);
}

describe("stats repository queries (integration)", () => {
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

    db = createDb({ DATABASE_URL: connectionUri }, { maxConnections: 10 });
  }, 120_000);

  afterAll(async () => {
    await db.disconnect();
    await container.stop();
  });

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

  async function seedKnownDataset() {
    const repoId = 9007199254740993n; // > MAX_SAFE_INTEGER to verify BigInt -> string safety
    const otherRepoId = 9007199254740994n;

    await installations.upsert(db.client, {
      id: 1001n,
      accountLogin: "acme",
      accountType: "Organization",
    });

    await repositories.upsert(db.client, {
      id: repoId,
      installationId: 1001n,
      fullName: "acme/api",
      defaultBranch: "main",
      isPrivate: true,
    });
    await repositories.upsert(db.client, {
      id: otherRepoId,
      installationId: 1001n,
      fullName: "acme/web",
      defaultBranch: "main",
      isPrivate: false,
    });

    const pr1 = await pullRequests.upsert(db.client, {
      repositoryId: repoId,
      number: 10,
      title: "Refactor billing",
      authorLogin: "alice",
      baseRef: "main",
      headRef: "feat/billing",
      latestHeadSha: sha("1"),
      state: "open",
      isDraft: false,
    });
    const pr2 = await pullRequests.upsert(db.client, {
      repositoryId: repoId,
      number: 11,
      title: "Add auth guard",
      authorLogin: "bob",
      baseRef: "main",
      headRef: "feat/auth",
      latestHeadSha: sha("2"),
      state: "open",
      isDraft: false,
    });

    const day1 = new Date("2026-11-26T10:00:00.000Z");
    const day2 = new Date("2026-11-27T10:00:00.000Z");

    // Seed 5 runs in [2026-11-26, 2026-11-28):
    // - 3 succeeded: queueWaitMs [100, 200, 300], durationMs [1000, 2000, 3000]
    //   -> queueWaitP50 = 200, queueWaitP95 = 290
    //   -> durationP50 = 2000, durationP95 = 2900
    // - 1 failed, 1 skipped
    const r1 = await db.client.analysisRun.create({
      data: {
        id: randomUUID(),
        pullRequestId: pr1.id,
        repositoryId: repoId,
        headSha: sha("a"),
        baseSha: BASE_SHA,
        status: "succeeded",
        attempt: 1,
        queuedAt: day1,
        finishedAt: new Date("2026-11-26T10:00:01.000Z"),
        queueWaitMs: 100,
        durationMs: 1000,
        stageTimings: { fetch_diff: 200, llm: 800 },
        signals: { impact: { truncated: false } },
        analyzerVersion: "0.1.0",
      },
    });
    const r2 = await db.client.analysisRun.create({
      data: {
        id: randomUUID(),
        pullRequestId: pr1.id,
        repositoryId: repoId,
        headSha: sha("b"),
        baseSha: BASE_SHA,
        status: "succeeded",
        attempt: 1,
        queuedAt: day1,
        finishedAt: new Date("2026-11-26T10:00:02.000Z"),
        queueWaitMs: 200,
        durationMs: 2000,
        stageTimings: { fetch_diff: 400, llm: 1600 },
        analyzerVersion: "0.1.0",
      },
    });
    const r3 = await db.client.analysisRun.create({
      data: {
        id: randomUUID(),
        pullRequestId: pr2.id,
        repositoryId: repoId,
        headSha: sha("c"),
        baseSha: BASE_SHA,
        status: "succeeded",
        attempt: 1,
        queuedAt: day2,
        finishedAt: new Date("2026-11-27T10:00:03.000Z"),
        queueWaitMs: 300,
        durationMs: 3000,
        stageTimings: { fetch_diff: 500, llm: 2500 },
        analyzerVersion: "0.1.0",
      },
    });
    await db.client.analysisRun.create({
      data: {
        id: randomUUID(),
        pullRequestId: pr2.id,
        repositoryId: repoId,
        headSha: sha("d"),
        baseSha: BASE_SHA,
        status: "failed",
        attempt: 3,
        errorCode: "upstream_error",
        queuedAt: day2,
        finishedAt: new Date("2026-11-27T11:00:00.000Z"),
        analyzerVersion: "0.1.0",
      },
    });
    await db.client.analysisRun.create({
      data: {
        id: randomUUID(),
        pullRequestId: pr2.id,
        repositoryId: repoId,
        headSha: sha("e"),
        baseSha: BASE_SHA,
        status: "skipped",
        skipReason: "diff_too_large",
        attempt: 1,
        queuedAt: day2,
        finishedAt: new Date("2026-11-27T12:00:00.000Z"),
        analyzerVersion: "0.1.0",
      },
    });

    // Assessments: scores [20 (low), 50 (medium), 80 (high)] -> avg = 50.0
    await riskAssessments.upsertForRun(db.client, {
      runId: r1.id,
      score: 20,
      level: "low",
      confidence: 0.9,
      summary: "Low risk",
      categories: {},
      reasons: [],
      recommendations: [],
      truncated: false,
      promptVersion: "v1",
      schemaVersion: 1,
      model: "claude-sonnet-4-5",
    });
    await riskAssessments.upsertForRun(db.client, {
      runId: r2.id,
      score: 50,
      level: "medium",
      confidence: 0.85,
      summary: "Medium risk",
      categories: {},
      reasons: [],
      recommendations: [],
      truncated: false,
      promptVersion: "v1",
      schemaVersion: 1,
      model: "claude-sonnet-4-5",
    });
    await riskAssessments.upsertForRun(db.client, {
      runId: r3.id,
      score: 80,
      level: "high",
      confidence: 0.8,
      summary: "High risk",
      categories: {},
      reasons: [],
      recommendations: [],
      truncated: false,
      promptVersion: "v1",
      schemaVersion: 1,
      model: "claude-sonnet-4-5",
    });

    await impactFindings.replaceForRun(db.client, {
      runId: r1.id,
      findings: [
        {
          changedFile: "src/billing.ts",
          impactedFile: "src/api.ts",
          depth: 1,
          isTest: false,
        },
      ],
    });

    // Usage: input = 1000 + 2000 + 3000 = 6000, output = 100 + 200 + 300 = 600, cost = 0.06
    await usage.record(db.client, {
      runId: r1.id,
      repositoryId: repoId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempt: 1,
      inputTokens: 1000,
      outputTokens: 100,
      costUsd: 0.01,
      latencyMs: 800,
      status: "ok",
    });
    await usage.record(db.client, {
      runId: r2.id,
      repositoryId: repoId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempt: 1,
      inputTokens: 2000,
      outputTokens: 200,
      costUsd: 0.02,
      latencyMs: 1600,
      status: "ok",
    });
    await usage.record(db.client, {
      runId: r3.id,
      repositoryId: repoId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      promptVersion: "v1",
      attempt: 1,
      inputTokens: 3000,
      outputTokens: 300,
      costUsd: 0.03,
      latencyMs: 2500,
      status: "ok",
    });

    // Align llm_usage created_at with day1 / day2 for deterministic timeseries
    await db.client
      .$executeRaw`UPDATE llm_usage SET created_at = ${day1} WHERE run_id IN (${r1.id}::uuid, ${r2.id}::uuid)`;
    await db.client
      .$executeRaw`UPDATE llm_usage SET created_at = ${day2} WHERE run_id = ${r3.id}::uuid`;

    return { repoId, otherRepoId, r1, r2, r3 };
  }

  it("computes exact repository list, summary percentiles/sums, timeseries, cursor pagination, and run detail", async () => {
    const { repoId, r1 } = await seedKnownDataset();
    const from = new Date("2026-11-25T00:00:00.000Z");
    const to = new Date("2026-11-28T00:00:00.000Z");

    const repos = await stats.listRepositories(db.client, { from, to });
    expect(repos).toHaveLength(2);
    expect(repos[0]).toEqual({
      id: "9007199254740993",
      fullName: "acme/api",
      isPrivate: true,
      runs30d: 5,
      avgScore30d: 50,
      costUsd30d: 0.06,
      lastRunAt: "2026-11-27T10:00:00.000Z",
    });

    const filteredRepos = await stats.listRepositories(db.client, {
      accessibleRepoIds: [repoId],
      from,
      to,
    });
    expect(filteredRepos).toHaveLength(1);
    expect(filteredRepos[0]?.id).toBe("9007199254740993");

    const summary = await stats.getRepositorySummary(db.client, {
      repositoryId: repoId,
      from,
      to,
    });
    expect(summary).toEqual({
      repository: { id: "9007199254740993", fullName: "acme/api" },
      range: { from: "2026-11-25", to: "2026-11-28" },
      runs: { total: 5, succeeded: 3, failed: 1, skipped: 1, superseded: 0 },
      latencyMs: {
        queueWaitP50: 200,
        queueWaitP95: 290,
        durationP50: 2000,
        durationP95: 2900,
      },
      tokens: { input: 6000, output: 600, costUsd: 0.06 },
      risk: {
        avgScore: 50,
        distribution: { low: 1, medium: 1, high: 1, critical: 0 },
      },
    });

    const latencySeries = await stats.getLatencyTimeseries(db.client, {
      repositoryId: repoId,
      from,
      to,
    });
    expect(latencySeries).toEqual([
      { ts: "2026-11-26", p50Ms: 1650, p95Ms: 2145 },
      { ts: "2026-11-27", p50Ms: 3300, p95Ms: 3300 },
    ]);

    const usageSeries = await stats.getUsageTimeseries(db.client, {
      repositoryId: repoId,
      from,
      to,
    });
    expect(usageSeries).toEqual([
      { ts: "2026-11-26", inputTokens: 3000, outputTokens: 300, costUsd: 0.03 },
      { ts: "2026-11-27", inputTokens: 3000, outputTokens: 300, costUsd: 0.03 },
    ]);

    const riskSeries = await stats.getRiskTimeseries(db.client, {
      repositoryId: repoId,
      from,
      to,
    });
    expect(riskSeries).toEqual([
      { ts: "2026-11-26", avgScore: 35, runs: 2 },
      { ts: "2026-11-27", avgScore: 80, runs: 1 },
    ]);

    const page1 = await stats.listRepositoryRuns(db.client, {
      repositoryId: repoId,
      limit: 2,
    });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const cursor = stats.decodeRunCursor(page1.nextCursor ?? "");
    expect(cursor).not.toBeNull();
    const page2 = await stats.listRepositoryRuns(db.client, {
      repositoryId: repoId,
      limit: 2,
      cursor: cursor ?? undefined,
    });
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).not.toBeNull();

    const detail = await stats.getRunDetail(db.client, r1.id);
    expect(detail).toMatchObject({
      id: r1.id,
      repositoryId: "9007199254740993",
      status: "succeeded",
      pullRequest: {
        number: 10,
        title: "Refactor billing",
        url: "https://github.com/acme/api/pull/10",
      },
      timings: {
        queueWaitMs: 100,
        durationMs: 1000,
        stages: { fetch_diff: 200, llm: 800 },
      },
      assessment: {
        score: 20,
        level: "low",
        confidence: 0.9,
      },
      impact: {
        truncated: false,
        items: [
          {
            changedFile: "src/billing.ts",
            impactedFile: "src/api.ts",
            depth: 1,
            isTest: false,
          },
        ],
      },
    });
  });

  it("uses repository_id+queued_at and repository_id+created_at indexes in EXPLAIN (ANALYZE)", async () => {
    const { repoId } = await seedKnownDataset();
    const from = new Date("2026-11-25T00:00:00.000Z");
    const to = new Date("2026-11-28T00:00:00.000Z");

    const plans = await db.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;

      const runsPlanRows = await tx.$queryRaw<Array<{ "QUERY PLAN": string }>>(Prisma.sql`
        EXPLAIN (ANALYZE, FORMAT TEXT)
        SELECT COUNT(*)
        FROM analysis_runs
        WHERE repository_id = ${repoId}
          AND queued_at >= ${from}
          AND queued_at < ${to}
      `);

      const usagePlanRows = await tx.$queryRaw<Array<{ "QUERY PLAN": string }>>(Prisma.sql`
        EXPLAIN (ANALYZE, FORMAT TEXT)
        SELECT COALESCE(SUM(input_tokens), 0)
        FROM llm_usage
        WHERE repository_id = ${repoId}
          AND created_at >= ${from}
          AND created_at < ${to}
      `);

      return {
        runsPlan: runsPlanRows.map((r) => r["QUERY PLAN"]).join("\n"),
        usagePlan: usagePlanRows.map((r) => r["QUERY PLAN"]).join("\n"),
      };
    });

    expect(plans.runsPlan).toContain("analysis_runs_repository_id_queued_at_idx");
    expect(plans.usagePlan).toContain("llm_usage_repository_id_created_at_idx");
  });
});
