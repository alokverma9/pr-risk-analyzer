import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

export type ReadinessCheckFn = () => Promise<void>;

export interface ReadinessChecks {
  postgres?: ReadinessCheckFn | undefined;
}

export interface HealthRoutesOptions {
  readinessChecks?: ReadinessChecks | undefined;
}

const healthResponseSchema = z.object({
  status: z.literal("ok"),
});

const readyResponseSchema = z.object({
  status: z.literal("ready"),
  checks: z.object({
    postgres: z.literal("ok"),
  }),
});

const notReadyResponseSchema = z.object({
  status: z.literal("not_ready"),
  checks: z.object({
    postgres: z.enum(["ok", "error"]),
  }),
});

/**
 * Registers process liveness (`GET /healthz`) and dependency readiness (`GET /readyz`) routes.
 */
export const healthRoutes: FastifyPluginAsyncZod<HealthRoutesOptions> = async (app, options) => {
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

  app.get(
    "/readyz",
    {
      schema: {
        response: {
          200: readyResponseSchema,
          503: notReadyResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const checkPostgres = options.readinessChecks?.postgres;
      let postgresStatus: "ok" | "error" = "error";

      if (checkPostgres !== undefined) {
        try {
          await checkPostgres();
          postgresStatus = "ok";
        } catch (error: unknown) {
          request.log.warn({ err: error, check: "postgres" }, "Readiness check failed");
        }
      }

      if (postgresStatus === "ok") {
        return reply.status(200).send({
          status: "ready" as const,
          checks: { postgres: "ok" as const },
        });
      }

      return reply.status(503).send({
        status: "not_ready" as const,
        checks: { postgres: postgresStatus },
      });
    },
  );
};
