import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { type MetricsRegistry, UnauthorizedError, verifyMetricsBearerToken } from "@pra/shared";

export interface MetricsRoutesOptions {
  metrics: MetricsRegistry;
  metricsToken: string;
}

/**
 * Registers the Prometheus scrape endpoint `GET /metrics` protected by bearer token auth (SECURITY A-05).
 */
export const metricsRoutes: FastifyPluginAsyncZod<MetricsRoutesOptions> = async (app, options) => {
  await Promise.resolve();

  app.get("/metrics", async (request, reply) => {
    if (!verifyMetricsBearerToken(request.headers.authorization, options.metricsToken)) {
      throw new UnauthorizedError("Invalid or missing metrics bearer token");
    }

    const payload = await options.metrics.metrics();
    return reply.status(200).header("content-type", options.metrics.contentType()).send(payload);
  });
};
