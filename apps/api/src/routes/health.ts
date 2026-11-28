import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

const healthResponseSchema = z.object({
  status: z.literal("ok"),
});

/**
 * Registers process liveness routes (`GET /healthz`).
 * Performs no dependency checks so orchestration probes can distinguish alive vs ready.
 */
export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  await Promise.resolve();

  app.get(
    "/healthz",
    {
      schema: {
        response: {
          200: healthResponseSchema,
        },
      },
    },
    () => ({ status: "ok" as const }),
  );
};
