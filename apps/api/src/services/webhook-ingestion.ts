import { createHash } from "node:crypto";
import {
  deliveries,
  installations,
  type InstallationStatus,
  type Prisma,
  type PrismaClient,
  pullRequests,
  repositories,
  runs,
} from "@pra/db";
import { enqueueAnalysis, type PrAnalysisQueue } from "@pra/queue";
import { ANALYZER_VERSION, type Logger } from "@pra/shared";
import type {
  InstallationRepositoriesWebhookPayload,
  InstallationWebhookPayload,
  PullRequestWebhookPayload,
  WebhookResponse,
} from "../routes/webhooks/schemas.js";

const ANALYZED_PR_ACTIONS = new Set(["opened", "synchronize", "reopened", "ready_for_review"]);

export type IngestionLogger = Pick<Logger, "info" | "warn" | "error">;

export interface WebhookIngestionDeps {
  db: PrismaClient;
  queue: PrAnalysisQueue;
  logger: IngestionLogger;
  now?: (() => Date) | undefined;
}

export interface RawWebhookContext {
  deliveryId: string;
  event: string;
  rawBody: Buffer;
  rawJson: Prisma.InputJsonValue;
}

type TxPlan = { kind: "response"; response: WebhookResponse } | { kind: "enqueue"; runId: string };

function sha256Hex(rawBody: Buffer): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

function deriveRepoOwner(payload: PullRequestWebhookPayload): string {
  if (payload.repository.owner !== undefined) {
    return payload.repository.owner.login;
  }
  const slashIndex = payload.repository.full_name.indexOf("/");
  return slashIndex > 0 ? payload.repository.full_name.slice(0, slashIndex) : "unknown";
}

function mapInstallationActionToStatus(action: string): InstallationStatus | null {
  switch (action) {
    case "created":
    case "unsuspend":
      return "active";
    case "suspend":
      return "suspended";
    case "deleted":
      return "deleted";
    default:
      return null;
  }
}

async function ensureActiveInstallation(
  tx: Prisma.TransactionClient,
  input: { id: bigint; accountLogin: string; accountType: string },
): Promise<InstallationStatus> {
  const existing = await installations.findById(tx, input.id);
  if (existing !== null) {
    return existing.status;
  }

  await tx.installation.createMany({
    data: [
      {
        id: input.id,
        accountLogin: input.accountLogin,
        accountType: input.accountType,
        status: "active",
      },
    ],
    skipDuplicates: true,
  });

  return "active";
}

/**
 * Ingests a `pull_request` webhook idempotently inside a single PostgreSQL transaction,
 * then enqueues the analysis job after commit. Returns HTTP 503 if Redis is unavailable
 * and records `failed` on the delivery row so it never remains stuck in `received`.
 */
export async function ingestPullRequestWebhook(
  deps: WebhookIngestionDeps,
  ctx: RawWebhookContext,
  payload: PullRequestWebhookPayload,
): Promise<WebhookResponse> {
  const getNow = deps.now ?? (() => new Date());
  const payloadSha256 = sha256Hex(ctx.rawBody);

  const plan = await deps.db.$transaction<TxPlan>(
    async (tx) => {
      const { inserted } = await deliveries.insertIfAbsent(tx, {
        deliveryId: ctx.deliveryId,
        event: ctx.event,
        action: payload.action,
        installationId: payload.installation.id,
        repositoryId: payload.repository.id,
        payloadSha256,
        payload: ctx.rawJson,
      });

      if (!inserted) {
        const existingDelivery = await tx.webhookDelivery.findUnique({
          where: { deliveryId: ctx.deliveryId },
        });

        if (existingDelivery?.status === "failed") {
          const failedRun = await tx.analysisRun.findFirst({
            where: {
              triggerDeliveryId: ctx.deliveryId,
              status: "queued",
            },
            select: { id: true },
          });

          if (failedRun !== null) {
            return { kind: "enqueue", runId: failedRun.id };
          }
        }

        return { kind: "response", response: { status: "duplicate" } };
      }

      const installationStatus = await ensureActiveInstallation(tx, {
        id: payload.installation.id,
        accountLogin: deriveRepoOwner(payload),
        accountType: payload.repository.owner?.type ?? "User",
      });

      if (installationStatus !== "active") {
        await deliveries.markStatus(tx, {
          deliveryId: ctx.deliveryId,
          status: "ignored",
          processedAt: getNow(),
        });
        return {
          kind: "response",
          response: { status: "ignored", reason: "installation_inactive" },
        };
      }

      if (payload.action === "closed") {
        await repositories.upsert(tx, {
          id: payload.repository.id,
          installationId: payload.installation.id,
          fullName: payload.repository.full_name,
          defaultBranch: payload.repository.default_branch,
          isPrivate: payload.repository.private,
        });

        const pr = await pullRequests.upsert(tx, {
          repositoryId: payload.repository.id,
          number: payload.number,
          title: payload.pull_request.title,
          authorLogin: payload.pull_request.user?.login ?? "ghost",
          baseRef: payload.pull_request.base.ref,
          headRef: payload.pull_request.head.ref,
          latestHeadSha: payload.pull_request.head.sha,
          state: payload.pull_request.merged ? "merged" : "closed",
          isDraft: payload.pull_request.draft,
        });

        await runs.supersedeOlder(tx, {
          pullRequestId: pr.id,
          statuses: ["queued"],
          finishedAt: getNow(),
        });

        await deliveries.markStatus(tx, {
          deliveryId: ctx.deliveryId,
          status: "ignored",
          processedAt: getNow(),
        });
        return {
          kind: "response",
          response: { status: "ignored", reason: "action_not_handled" },
        };
      }

      if (!ANALYZED_PR_ACTIONS.has(payload.action)) {
        await deliveries.markStatus(tx, {
          deliveryId: ctx.deliveryId,
          status: "ignored",
          processedAt: getNow(),
        });
        return {
          kind: "response",
          response: { status: "ignored", reason: "action_not_handled" },
        };
      }

      if (payload.pull_request.draft) {
        await deliveries.markStatus(tx, {
          deliveryId: ctx.deliveryId,
          status: "ignored",
          processedAt: getNow(),
        });
        return {
          kind: "response",
          response: { status: "ignored", reason: "draft_pr" },
        };
      }

      await repositories.upsert(tx, {
        id: payload.repository.id,
        installationId: payload.installation.id,
        fullName: payload.repository.full_name,
        defaultBranch: payload.repository.default_branch,
        isPrivate: payload.repository.private,
      });

      const pr = await pullRequests.upsert(tx, {
        repositoryId: payload.repository.id,
        number: payload.number,
        title: payload.pull_request.title,
        authorLogin: payload.pull_request.user?.login ?? "ghost",
        baseRef: payload.pull_request.base.ref,
        headRef: payload.pull_request.head.ref,
        latestHeadSha: payload.pull_request.head.sha,
        state: payload.pull_request.state,
        isDraft: false,
      });

      await runs.supersedeOlder(tx, {
        pullRequestId: pr.id,
        excludeHeadSha: payload.pull_request.head.sha,
        finishedAt: getNow(),
      });

      const { run } = await runs.createIfAbsent(tx, {
        pullRequestId: pr.id,
        repositoryId: payload.repository.id,
        headSha: payload.pull_request.head.sha,
        baseSha: payload.pull_request.base.sha,
        triggerDeliveryId: ctx.deliveryId,
        analyzerVersion: ANALYZER_VERSION,
      });

      return { kind: "enqueue", runId: run.id };
    },
    { maxWait: 15_000, timeout: 20_000 },
  );

  if (plan.kind === "response") {
    return plan.response;
  }

  try {
    await enqueueAnalysis(deps.queue, plan.runId);
  } catch (error: unknown) {
    try {
      await deliveries.markStatus(deps.db, {
        deliveryId: ctx.deliveryId,
        status: "failed",
        errorMessage: "Queue unavailable",
        processedAt: getNow(),
      });
    } catch (markError: unknown) {
      deps.logger.error(
        { err: markError, deliveryId: ctx.deliveryId, runId: plan.runId },
        "Failed to mark delivery failed after queue error",
      );
    }

    throw error;
  }

  const completedAt = getNow();
  await runs.markEnqueued(deps.db, plan.runId, completedAt);
  await deliveries.markStatus(deps.db, {
    deliveryId: ctx.deliveryId,
    status: "enqueued",
    processedAt: completedAt,
  });

  deps.logger.info(
    {
      deliveryId: ctx.deliveryId,
      runId: plan.runId,
      repo: payload.repository.full_name,
      prNumber: payload.number,
      action: payload.action,
    },
    "Enqueued PR analysis run",
  );

  return { status: "accepted", runId: plan.runId };
}

/**
 * Ingests `installation` lifecycle webhooks (`created`, `deleted`, `suspend`, `unsuspend`).
 */
export async function ingestInstallationWebhook(
  deps: WebhookIngestionDeps,
  ctx: RawWebhookContext,
  payload: InstallationWebhookPayload,
): Promise<WebhookResponse> {
  const getNow = deps.now ?? (() => new Date());
  const payloadSha256 = sha256Hex(ctx.rawBody);

  return deps.db.$transaction<WebhookResponse>(async (tx) => {
    const { inserted } = await deliveries.insertIfAbsent(tx, {
      deliveryId: ctx.deliveryId,
      event: ctx.event,
      action: payload.action,
      installationId: payload.installation.id,
      payloadSha256,
      payload: ctx.rawJson,
    });

    if (!inserted) {
      return { status: "duplicate" };
    }

    const nextStatus = mapInstallationActionToStatus(payload.action);
    if (nextStatus === null) {
      await deliveries.markStatus(tx, {
        deliveryId: ctx.deliveryId,
        status: "ignored",
        processedAt: getNow(),
      });
      return { status: "ignored", reason: "action_not_handled" };
    }

    await installations.upsert(tx, {
      id: payload.installation.id,
      accountLogin: payload.installation.account.login,
      accountType: payload.installation.account.type,
      status: nextStatus,
    });

    if (nextStatus === "deleted") {
      await tx.repository.updateMany({
        where: { installationId: payload.installation.id },
        data: { isActive: false },
      });
    } else if (payload.action === "created") {
      for (const repo of payload.repositories) {
        await repositories.upsert(tx, {
          id: repo.id,
          installationId: payload.installation.id,
          fullName: repo.full_name,
          defaultBranch: repo.default_branch ?? "main",
          isPrivate: repo.private,
          isActive: true,
        });
      }
    }

    await deliveries.markStatus(tx, {
      deliveryId: ctx.deliveryId,
      status: "processed",
      processedAt: getNow(),
    });

    deps.logger.info(
      {
        event: "webhook.installation_changed",
        deliveryId: ctx.deliveryId,
        installationId: payload.installation.id.toString(10),
        accountLogin: payload.installation.account.login,
        action: payload.action,
        status: nextStatus,
      },
      "Processed installation lifecycle webhook",
    );

    return { status: "accepted" };
  });
}

/**
 * Ingests `installation_repositories` webhooks (`added`, `removed`).
 */
export async function ingestInstallationRepositoriesWebhook(
  deps: WebhookIngestionDeps,
  ctx: RawWebhookContext,
  payload: InstallationRepositoriesWebhookPayload,
): Promise<WebhookResponse> {
  const getNow = deps.now ?? (() => new Date());
  const payloadSha256 = sha256Hex(ctx.rawBody);

  return deps.db.$transaction<WebhookResponse>(async (tx) => {
    const { inserted } = await deliveries.insertIfAbsent(tx, {
      deliveryId: ctx.deliveryId,
      event: ctx.event,
      action: payload.action,
      installationId: payload.installation.id,
      payloadSha256,
      payload: ctx.rawJson,
    });

    if (!inserted) {
      return { status: "duplicate" };
    }

    const installationStatus = await ensureActiveInstallation(tx, {
      id: payload.installation.id,
      accountLogin: payload.installation.account.login,
      accountType: payload.installation.account.type,
    });

    if (installationStatus !== "active") {
      await deliveries.markStatus(tx, {
        deliveryId: ctx.deliveryId,
        status: "ignored",
        processedAt: getNow(),
      });
      return { status: "ignored", reason: "installation_inactive" };
    }

    if (payload.action === "added") {
      for (const repo of payload.repositories_added) {
        await repositories.upsert(tx, {
          id: repo.id,
          installationId: payload.installation.id,
          fullName: repo.full_name,
          defaultBranch: repo.default_branch ?? "main",
          isPrivate: repo.private,
          isActive: true,
        });
      }
    } else if (payload.action === "removed") {
      const removedIds = payload.repositories_removed.map((repo) => repo.id);
      await repositories.deactivateMany(tx, removedIds);
    } else {
      await deliveries.markStatus(tx, {
        deliveryId: ctx.deliveryId,
        status: "ignored",
        processedAt: getNow(),
      });
      return { status: "ignored", reason: "action_not_handled" };
    }

    await deliveries.markStatus(tx, {
      deliveryId: ctx.deliveryId,
      status: "processed",
      processedAt: getNow(),
    });

    deps.logger.info(
      {
        event: "webhook.installation_repositories_changed",
        deliveryId: ctx.deliveryId,
        installationId: payload.installation.id.toString(10),
        action: payload.action,
        addedCount: payload.repositories_added.length,
        removedCount: payload.repositories_removed.length,
      },
      "Processed installation_repositories webhook",
    );

    return { status: "accepted" };
  });
}

/**
 * Records an unhandled GitHub event idempotently as `ignored`.
 */
export async function ingestIgnoredEventWebhook(
  deps: WebhookIngestionDeps,
  ctx: RawWebhookContext,
): Promise<WebhookResponse> {
  const getNow = deps.now ?? (() => new Date());
  const payloadSha256 = sha256Hex(ctx.rawBody);

  return deps.db.$transaction<WebhookResponse>(async (tx) => {
    const { inserted } = await deliveries.insertIfAbsent(tx, {
      deliveryId: ctx.deliveryId,
      event: ctx.event,
      payloadSha256,
      payload: ctx.rawJson,
      status: "ignored",
    });

    if (!inserted) {
      return { status: "duplicate" };
    }

    await deliveries.markStatus(tx, {
      deliveryId: ctx.deliveryId,
      status: "ignored",
      processedAt: getNow(),
    });

    return { status: "ignored", reason: "event_not_handled" };
  });
}
