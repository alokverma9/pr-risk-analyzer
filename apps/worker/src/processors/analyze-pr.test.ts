import { Writable } from "node:stream";
import { runs, type DbClient } from "@pra/db";
import type { GithubInstallationClient } from "@pra/github";
import { createLogger, createMetricsRegistry } from "@pra/shared";
import { type Job } from "bullmq";
import { describe, expect, it, vi } from "vitest";
import { createAnalyzePrProcessor } from "./analyze-pr.js";

function createMemoryLogStream(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      callback();
    },
  });

  return {
    stream,
    lines: () =>
      chunks
        .join("")
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe("createAnalyzePrProcessor observability", () => {
  it("correlates pipeline logs with deliveryId, runId, repo, prNumber and records metrics", async () => {
    const runId = "11111111-1111-4111-8111-111111111111";
    const deliveryId = "22222222-2222-4222-8222-222222222222";
    const queuedAt = new Date("2026-11-29T10:00:00.000Z");
    const startedAt = new Date("2026-11-29T10:00:02.000Z");
    const finishedAt = new Date("2026-11-29T10:00:05.000Z");

    const contextRecord = {
      id: runId,
      repositoryId: 123n,
      headSha: "a".repeat(40),
      baseSha: "b".repeat(40),
      triggerDeliveryId: deliveryId,
      status: "queued" as const,
      attempt: 0,
      queuedAt,
      pullRequest: {
        id: "33333333-3333-4333-8333-333333333333",
        number: 42,
        title: "Add observability",
        authorLogin: "octocat",
        baseRef: "main",
        headRef: "feat/obs",
        latestHeadSha: "a".repeat(40),
        repository: {
          id: 123n,
          fullName: "acme/api",
          installationId: 456n,
          dailyTokenBudget: 100000,
        },
      },
    };

    vi.spyOn(runs, "findByIdWithContext").mockResolvedValue(
      contextRecord as unknown as Awaited<ReturnType<typeof runs.findByIdWithContext>>,
    );
    vi.spyOn(runs, "claim").mockResolvedValue({
      id: runId,
      startedAt,
      attempt: 1,
    } as unknown as Awaited<ReturnType<typeof runs.claim>>);
    vi.spyOn(runs, "finish").mockResolvedValue(
      undefined as unknown as Awaited<ReturnType<typeof runs.finish>>,
    );

    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: "info", destination: stream });
    const metrics = createMetricsRegistry({ collectDefaultMetrics: false });

    let callCount = 0;
    const now = () => {
      callCount += 1;
      return callCount === 1 ? startedAt : finishedAt;
    };

    const mockGithubClient = {} as GithubInstallationClient;
    const processor = createAnalyzePrProcessor({
      db: {} as DbClient,
      getInstallationClient: vi.fn().mockResolvedValue(mockGithubClient),
      maxDiffBytes: 1024 * 1024,
      logger,
      metrics,
      now,
      stages: [
        {
          name: "fetch_diff",
          run: async (ctx) => {
            ctx.logger.info("Stage running inside pipeline");
            await Promise.resolve();
            return "completed";
          },
        },
      ],
    });

    await processor({
      id: "job-1",
      data: { runId },
      attemptsMade: 0,
      attemptsStarted: 1,
      stalledCounter: 0,
    } as unknown as Job);

    const logEntries = lines();
    const stageEntry = logEntries.find((entry) => entry["msg"] === "Stage running inside pipeline");
    expect(stageEntry).toMatchObject({
      deliveryId,
      runId,
      repo: "acme/api",
      prNumber: 42,
    });

    const finishedEntry = logEntries.find((entry) => entry["msg"] === "Analysis run succeeded");
    expect(finishedEntry).toMatchObject({
      deliveryId,
      runId,
      repo: "acme/api",
      prNumber: 42,
    });

    const metricsText = await metrics.metrics();
    expect(metricsText).toContain('analysis_runs_total{status="succeeded",skip_reason="none"} 1');
    expect(metricsText).toContain('analysis_duration_seconds_count{stage="fetch_diff"} 1');
    expect(metricsText).toContain("queue_wait_seconds_count 1");
  });
});
