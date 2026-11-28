import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import type { PrismaClient } from "@pra/db";
import type { PrAnalysisQueue } from "@pra/queue";
import type { AppConfig, Logger } from "@pra/shared";
import { type AppFastifyInstance, registerErrorHandlers } from "./plugins/error-handler.js";
import { healthRoutes, type ReadinessChecks } from "./routes/health.js";
import { githubWebhookRoutes } from "./routes/webhooks/github.js";

export type { AppFastifyInstance, ReadinessChecks };

export interface BuildAppDeps {
  config: AppConfig;
  logger: Logger;
  readinessChecks?: ReadinessChecks | undefined;
  db?: PrismaClient | undefined;
  queue?: PrAnalysisQueue | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Builds and configures the Fastify API application without binding to a network port.
 */
export function buildApp(deps: BuildAppDeps): AppFastifyInstance {
  const app = fastify({
    loggerInstance: deps.logger,
    requestIdHeader: "x-request-id",
    logController: new fastify.LogController({ requestIdLogLabel: "requestId" }),
    genReqId: () => randomUUID(),
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registerErrorHandlers(app);
  void app.register(healthRoutes, { readinessChecks: deps.readinessChecks });
  void app.register(githubWebhookRoutes, {
    config: deps.config,
    db: deps.db,
    queue: deps.queue,
    now: deps.now,
  });

  return app;
}
