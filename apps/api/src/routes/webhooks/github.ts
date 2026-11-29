import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@pra/db";
import { verifyWebhookSignature } from "@pra/github";
import type { PrAnalysisQueue } from "@pra/queue";
import {
  type AppConfig,
  AppError,
  ERROR_CODES,
  type MetricsRegistry,
  RateLimitedError,
  UnauthorizedError,
  UpstreamError,
  ValidationError,
  WEBHOOK_BODY_LIMIT_BYTES,
} from "@pra/shared";
import { WEBHOOK_ROUTE_RATE_LIMIT } from "../../plugins/rate-limit.js";
import {
  ingestIgnoredEventWebhook,
  ingestInstallationRepositoriesWebhook,
  ingestInstallationWebhook,
  ingestPullRequestWebhook,
  type WebhookIngestionDeps,
} from "../../services/webhook-ingestion.js";
import {
  createFailedSignatureLimiter,
  type FailedSignatureLimiter,
} from "./failed-signature-limiter.js";
import {
  deliveryIdSchema,
  installationRepositoriesWebhookSchema,
  installationWebhookSchema,
  pingWebhookSchema,
  pullRequestWebhookSchema,
  webhookResponseSchema,
} from "./schemas.js";

export interface WebhookRoutesOptions {
  config: AppConfig;
  db?: PrismaClient | undefined;
  redis?: Redis | undefined;
  queue?: PrAnalysisQueue | undefined;
  metrics?: MetricsRegistry | undefined;
  failedSignatureLimiter?: FailedSignatureLimiter | undefined;
  now?: (() => Date) | undefined;
}

const jsonValueSchema: z.ZodType<Prisma.InputJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(jsonValueSchema.nullable()),
    z.record(z.string(), jsonValueSchema.nullable()),
  ]),
);

function readSingleHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isJsonContentType(contentTypeHeader: string | string[] | undefined): boolean {
  if (typeof contentTypeHeader !== "string") {
    return false;
  }
  const mediaType = contentTypeHeader.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function getWebhookSecrets(config: AppConfig): string[] {
  return config.GITHUB_WEBHOOK_SECRET_PREVIOUS !== undefined
    ? [config.GITHUB_WEBHOOK_SECRET, config.GITHUB_WEBHOOK_SECRET_PREVIOUS]
    : [config.GITHUB_WEBHOOK_SECRET];
}

function parseJsonPayload(rawBody: Buffer): {
  unknownBody: unknown;
  jsonBody: Prisma.InputJsonValue;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch (error: unknown) {
    throw new ValidationError("Malformed JSON webhook payload", { cause: error });
  }

  const jsonChecked = jsonValueSchema.safeParse(parsed);
  if (!jsonChecked.success) {
    throw new ValidationError("Invalid JSON webhook payload");
  }

  return { unknownBody: parsed, jsonBody: jsonChecked.data };
}

function parseWithSchema<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError("Invalid webhook payload");
  }
  return parsed.data;
}

/**
 * Registers `POST /webhooks/github` in an encapsulated Fastify plugin so raw-body
 * buffer parsing and the 5 MB limit apply exclusively to the webhook route.
 */
export const githubWebhookRoutes: FastifyPluginAsyncZod<WebhookRoutesOptions> = async (
  app,
  options,
) => {
  await Promise.resolve();
  const failedSignatureLimiter =
    options.failedSignatureLimiter ?? createFailedSignatureLimiter({ redis: options.redis });

  app.removeContentTypeParser("application/json");
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer", bodyLimit: WEBHOOK_BODY_LIMIT_BYTES },
    (_request, body, done) => {
      done(null, body);
    },
  );

  app.post(
    "/webhooks/github",
    {
      config: {
        rateLimit: WEBHOOK_ROUTE_RATE_LIMIT,
      },
      bodyLimit: WEBHOOK_BODY_LIMIT_BYTES,
      schema: {
        response: {
          200: z.object({ status: z.literal("pong") }),
          202: webhookResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const startMs = performance.now();
      let metricEvent = "unknown";
      const recordOutcome = (outcome: string): void => {
        options.metrics?.webhookRequestsTotal.inc({ event: metricEvent, outcome });
        options.metrics?.webhookAckDurationSeconds.observe((performance.now() - startMs) / 1000);
      };

      try {
        // 1. Content-Type enforcement (size limit is enforced by Fastify bodyLimit -> 413)
        if (!isJsonContentType(request.headers["content-type"])) {
          throw new AppError({
            message: "Content-Type must be application/json",
            code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
            httpStatus: 415,
            retryable: false,
            title: "Unsupported media type",
          });
        }

        // 2. Required GitHub event & delivery headers
        const githubEvent = readSingleHeader(request.headers["x-github-event"]);
        if (githubEvent === undefined) {
          throw new ValidationError("Missing X-GitHub-Event header", {
            code: ERROR_CODES.MISSING_HEADER,
            title: "Missing required header",
          });
        }
        metricEvent = githubEvent;

        const rawDeliveryId = readSingleHeader(request.headers["x-github-delivery"]);
        if (rawDeliveryId === undefined) {
          throw new ValidationError("Missing X-GitHub-Delivery header", {
            code: ERROR_CODES.MISSING_HEADER,
            title: "Missing required header",
          });
        }

        // 3. Failed-signature IP throttle & signature verification over raw bytes BEFORE JSON parsing
        const blockStatus = await failedSignatureLimiter.isBlocked(request.ip);
        if (blockStatus.blocked) {
          recordOutcome("rate_limited");
          throw new RateLimitedError("Too many invalid webhook signatures", {
            retryAfterSeconds: blockStatus.retryAfterSeconds,
          });
        }

        const rawBody = z.instanceof(Buffer).parse(request.body);
        const signatureHeader = readSingleHeader(request.headers["x-hub-signature-256"]);

        if (
          !verifyWebhookSignature({
            rawBody,
            header: signatureHeader,
            secrets: getWebhookSecrets(options.config),
          })
        ) {
          const failureStatus = await failedSignatureLimiter.recordFailure(request.ip);
          request.log.warn(
            {
              event: "webhook.signature_invalid",
              ip: request.ip,
              deliveryId: rawDeliveryId,
              githubEvent,
              attemptCount: failureStatus.count,
            },
            "Rejected GitHub webhook due to invalid signature",
          );
          recordOutcome("invalid_signature");

          if (failureStatus.blocked) {
            throw new RateLimitedError("Too many invalid webhook signatures", {
              retryAfterSeconds: failureStatus.retryAfterSeconds,
            });
          }

          throw new UnauthorizedError("Invalid webhook signature", {
            code: ERROR_CODES.INVALID_SIGNATURE,
            title: "Invalid webhook signature",
          });
        }

        // 4. Validate delivery UUID and parse JSON payload
        const deliveryParsed = deliveryIdSchema.safeParse(rawDeliveryId);
        if (!deliveryParsed.success) {
          throw new ValidationError("Invalid X-GitHub-Delivery header");
        }
        const deliveryId = deliveryParsed.data;

        const { unknownBody, jsonBody } = parseJsonPayload(rawBody);

        if (githubEvent === "ping") {
          parseWithSchema(pingWebhookSchema, unknownBody);
          recordOutcome("accepted");
          return await reply.status(200).send({ status: "pong" as const });
        }

        if (options.db === undefined || options.queue === undefined) {
          throw new UpstreamError("Persistence or queue dependency not configured");
        }

        const deps: WebhookIngestionDeps = {
          db: options.db,
          queue: options.queue,
          logger: request.log,
          now: options.now,
        };
        const ctx = {
          deliveryId,
          event: githubEvent,
          rawBody,
          rawJson: jsonBody,
        };

        if (githubEvent === "pull_request") {
          const payload = parseWithSchema(pullRequestWebhookSchema, unknownBody);
          const result = await ingestPullRequestWebhook(deps, ctx, payload);
          recordOutcome(result.status);
          return await reply.status(202).send(result);
        }

        if (githubEvent === "installation") {
          const payload = parseWithSchema(installationWebhookSchema, unknownBody);
          const result = await ingestInstallationWebhook(deps, ctx, payload);
          recordOutcome(result.status);
          return await reply.status(202).send(result);
        }

        if (githubEvent === "installation_repositories") {
          const payload = parseWithSchema(installationRepositoriesWebhookSchema, unknownBody);
          const result = await ingestInstallationRepositoriesWebhook(deps, ctx, payload);
          recordOutcome(result.status);
          return await reply.status(202).send(result);
        }

        const ignored = await ingestIgnoredEventWebhook(deps, ctx);
        recordOutcome(ignored.status);
        return await reply.status(202).send(ignored);
      } catch (error: unknown) {
        if (!(error instanceof UnauthorizedError && error.code === ERROR_CODES.INVALID_SIGNATURE)) {
          recordOutcome("error");
        }
        throw error;
      }
    },
  );
};
