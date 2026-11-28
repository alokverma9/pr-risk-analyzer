import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

export type ReadinessCheckFn = () => Promise<void>;

export interface ReadinessChecks {
  postgres?: ReadinessCheckFn | undefined;
  redis?: ReadinessCheckFn | undefined;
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
    redis: z.literal("ok"),
  }),
});

const notReadyResponseSchema = z.object({
  status: z.literal("not_ready"),
  checks: z.object({
    postgres: z.enum(["ok", "error"]),
    redis: z.enum(["ok", "error"]),
  }),
});

async function runCheck(
  check: ReadinessCheckFn | undefined,
  name: "postgres" | "redis",
  logWarn: (err: unknown, checkName: string) => void,
): Promise<"ok" | "error"> {
  if (check === undefined) {
    return "error";
  }

  try {
    await check();
    return "ok";
  } catch (error: unknown) {
    logWarn(error, name);
    return "error";
  }
}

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
      const logFailure = (err: unknown, check: string): void => {
        request.log.warn({ err, check }, "Readiness check failed");
      };

      const [postgresStatus, redisStatus] = await Promise.all([
        runCheck(options.readinessChecks?.postgres, "postgres", logFailure),
        runCheck(options.readinessChecks?.redis, "redis", logFailure),
      ]);

      if (postgresStatus === "ok" && redisStatus === "ok") {
        return reply.status(200).send({
          status: "ready" as const,
          checks: {
            postgres: "ok" as const,
            redis: "ok" as const,
          },
        });
      }

      return reply.status(503).send({
        status: "not_ready" as const,
        checks: {
          postgres: postgresStatus,
          redis: redisStatus,
        },
      });
    },
  );
};
