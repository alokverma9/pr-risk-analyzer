import { randomUUID } from "node:crypto";
import fastifyCookie from "@fastify/cookie";
import fastify, { type FastifyRequest } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { PrismaClient } from "@pra/db";
import type { PrAnalysisQueue } from "@pra/queue";
import {
  type AppConfig,
  createMetricsRegistry,
  type Logger,
  type MetricsRegistry,
} from "@pra/shared";
import { createGitHubOAuthClient, type GitHubOAuthClient } from "./auth/github-oauth.js";
import { authRoutes, deriveCookieSecret } from "./auth/routes.js";
import type { DashboardSession, SessionStore } from "./auth/session-store.js";
import { type AppFastifyInstance, registerErrorHandlers } from "./plugins/error-handler.js";
import { registerRateLimit } from "./plugins/rate-limit.js";
import { hasSpaBuild, spaStaticPlugin } from "./plugins/spa-static.js";
import { healthRoutes, type ReadinessChecks } from "./routes/health.js";
import { metricsRoutes } from "./routes/metrics.js";
import { v1StatsRoutes } from "./routes/v1/stats.js";
import type { FailedSignatureLimiter } from "./routes/webhooks/failed-signature-limiter.js";
import { githubWebhookRoutes } from "./routes/webhooks/github.js";

export type { AppFastifyInstance, ReadinessChecks };

export interface BuildAppDeps {
  config: AppConfig;
  logger: Logger;
  readinessChecks?: ReadinessChecks | undefined;
  db?: PrismaClient | undefined;
  redis?: Redis | undefined;
  queue?: PrAnalysisQueue | undefined;
  metrics?: MetricsRegistry | undefined;
  sessionStore?: SessionStore | undefined;
  oauthClient?: GitHubOAuthClient | undefined;
  authenticate?: ((request: FastifyRequest) => Promise<DashboardSession>) | undefined;
  failedSignatureLimiter?: FailedSignatureLimiter | undefined;
  dashboardDistDir?: string | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Builds and configures the Fastify API application without binding to a network port.
 */
export function buildApp(deps: BuildAppDeps): AppFastifyInstance {
  const metrics = deps.metrics ?? createMetricsRegistry({ collectDefaultMetrics: false });

  const app = fastify({
    loggerInstance: deps.logger,
    requestIdHeader: "x-request-id",
    logController: new fastify.LogController({ requestIdLogLabel: "requestId" }),
    genReqId: () => randomUUID(),
    // Trust the reverse proxy (e.g. Caddy) in production so rate limiting uses
    // real client IPs from X-Forwarded-For (SECURITY H-04).
    trustProxy: deps.config.TRUST_PROXY ?? false,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  void app.register(fastifyCookie, {
    secret: deriveCookieSecret(deps.config.GITHUB_CLIENT_SECRET),
  });
  registerRateLimit(app, { redis: deps.redis });

  registerErrorHandlers(app, {
    skipNotFoundHandler: hasSpaBuild(deps.dashboardDistDir),
  });
  void app.register(spaStaticPlugin, { dashboardDistDir: deps.dashboardDistDir });
  void app.register(healthRoutes, { readinessChecks: deps.readinessChecks });
  void app.register(metricsRoutes, {
    metrics,
    metricsToken: deps.config.METRICS_TOKEN,
  });
  void app.register(authRoutes, {
    config: deps.config,
    oauthClient:
      deps.oauthClient ??
      createGitHubOAuthClient({
        clientId: deps.config.GITHUB_CLIENT_ID,
        clientSecret: deps.config.GITHUB_CLIENT_SECRET,
        publicBaseUrl: deps.config.PUBLIC_BASE_URL,
      }),
    sessionStore: deps.sessionStore,
  });
  void app.register(v1StatsRoutes, {
    config: deps.config,
    db: deps.db,
    now: deps.now,
    sessionStore: deps.sessionStore,
    authenticate: deps.authenticate,
  });
  void app.register(githubWebhookRoutes, {
    config: deps.config,
    db: deps.db,
    redis: deps.redis,
    queue: deps.queue,
    metrics,
    failedSignatureLimiter: deps.failedSignatureLimiter,
    now: deps.now,
  });

  return app;
}
