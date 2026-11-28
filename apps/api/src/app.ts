import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import type { AppConfig, Logger } from "@pra/shared";
import { type AppFastifyInstance, registerErrorHandlers } from "./plugins/error-handler.js";
import { healthRoutes } from "./routes/health.js";

export type { AppFastifyInstance };

export interface BuildAppDeps {
  config: AppConfig;
  logger: Logger;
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
  void app.register(healthRoutes);

  return app;
}
