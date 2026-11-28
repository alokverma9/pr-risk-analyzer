import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@pra/db";
import type { PrAnalysisQueue } from "@pra/queue";
import { createLogger, ERROR_CODES, UpstreamError } from "@pra/shared";
import { pullRequestWebhookSchema } from "../routes/webhooks/schemas.js";
import { ingestPullRequestWebhook } from "./webhook-ingestion.js";

describe("webhook-ingestion defensive edge cases", () => {
  it("logs and still throws UpstreamError when markStatus fails after queue outage", async () => {
    const logger = createLogger({ level: "silent" });
    const errorSpy = vi.spyOn(logger, "error");
    const runId = randomUUID();
    const deliveryId = randomUUID();

    const fakeTx = {
      webhookDelivery: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      installation: {
        findUnique: vi.fn().mockResolvedValue({ id: 50000001n, status: "active" }),
      },
      repository: {
        upsert: vi.fn().mockResolvedValue({ id: 60000001n }),
      },
      pullRequest: {
        upsert: vi.fn().mockResolvedValue({ id: randomUUID() }),
      },
      analysisRun: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        createManyAndReturn: vi.fn().mockResolvedValue([{ id: runId }]),
      },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      webhookDelivery: {
        updateManyAndReturn: vi.fn().mockRejectedValue(new Error("DB connection lost")),
      },
    } as unknown as PrismaClient;

    const fakeQueue = {
      add: vi.fn().mockRejectedValue(new Error("Redis ECONNREFUSED")),
    } as unknown as PrAnalysisQueue;

    const payload = pullRequestWebhookSchema.parse({
      action: "opened",
      number: 1,
      pull_request: {
        title: "Test",
        draft: false,
        state: "open",
        user: null,
        base: { ref: "main", sha: "0".repeat(40) },
        head: { ref: "feat", sha: "1".repeat(40) },
      },
      repository: {
        id: 60000001,
        full_name: "single-segment-name",
        private: false,
      },
      installation: { id: 50000001 },
    });

    const rawBody = Buffer.from("{}", "utf8");
    await expect(
      ingestPullRequestWebhook(
        { db: fakeDb, queue: fakeQueue, logger },
        { deliveryId, event: "pull_request", rawBody, rawJson: {} },
        payload,
      ),
    ).rejects.toMatchObject({
      name: UpstreamError.name,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("returns duplicate when a previously failed delivery has no queued run", async () => {
    const logger = createLogger({ level: "silent" });
    const deliveryId = randomUUID();

    const fakeTx = {
      webhookDelivery: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        findUnique: vi.fn().mockResolvedValue({ deliveryId, status: "failed" }),
      },
      analysisRun: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };

    const fakeDb = {
      $transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
    } as unknown as PrismaClient;

    const fakeQueue = { add: vi.fn() } as unknown as PrAnalysisQueue;
    const payload = pullRequestWebhookSchema.parse({
      action: "opened",
      number: 1,
      pull_request: {
        title: "Test",
        draft: false,
        state: "open",
        base: { ref: "main", sha: "0".repeat(40) },
        head: { ref: "feat", sha: "1".repeat(40) },
      },
      repository: {
        id: 60000001,
        full_name: "acme/repo",
        private: false,
      },
      installation: { id: 50000001 },
    });

    const result = await ingestPullRequestWebhook(
      { db: fakeDb, queue: fakeQueue, logger },
      { deliveryId, event: "pull_request", rawBody: Buffer.from("{}"), rawJson: {} },
      payload,
    );
    expect(result).toEqual({ status: "duplicate" });
  });
});
