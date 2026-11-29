import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { fromApiId, type PrismaClient, stats } from "@pra/db";
import { type AppConfig, NotFoundError, UpstreamError, ValidationError } from "@pra/shared";
import type { DashboardSession, SessionStore } from "../../auth/session-store.js";
import { API_V1_ROUTE_RATE_LIMIT } from "../../plugins/rate-limit.js";
import {
  assertRepoAccess,
  createRequireSessionHook,
  getAuthenticatedSession,
} from "./auth-hook.js";
import {
  dateRangeQuerySchema,
  meResponseSchema,
  repoIdParamsSchema,
  repositoriesResponseSchema,
  repositorySummaryResponseSchema,
  runDetailResponseSchema,
  runIdParamsSchema,
  runsListQuerySchema,
  runsListResponseSchema,
  timeseriesQuerySchema,
  timeseriesResponseSchema,
} from "./schemas.js";

const MS_PER_DAY = 86_400_000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 365;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface V1StatsRoutesOptions {
  config: AppConfig;
  db?: PrismaClient | undefined;
  now?: (() => Date) | undefined;
  sessionStore?: SessionStore | undefined;
  authenticate?: ((request: FastifyRequest) => Promise<DashboardSession>) | undefined;
}

function parseDateBound(raw: string, bound: "from" | "to"): Date {
  if (DATE_ONLY_PATTERN.test(raw)) {
    const parsed = new Date(`${raw}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      throw new ValidationError(`Invalid ${bound} date`);
    }
    if (bound === "to") {
      return new Date(parsed.getTime() + MS_PER_DAY);
    }
    return parsed;
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(`Invalid ${bound} date`);
  }
  return parsed;
}

function resolveDateRange(
  query: { from?: string | undefined; to?: string | undefined },
  now: Date,
): { from: Date; to: Date } {
  const to =
    query.to !== undefined
      ? parseDateBound(query.to, "to")
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const from =
    query.from !== undefined
      ? parseDateBound(query.from, "from")
      : new Date(to.getTime() - DEFAULT_RANGE_DAYS * MS_PER_DAY);

  if (from.getTime() >= to.getTime()) {
    throw new ValidationError("'from' must be earlier than 'to'");
  }
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * MS_PER_DAY) {
    throw new ValidationError(`Date range must not exceed ${String(MAX_RANGE_DAYS)} days`);
  }

  return { from, to };
}

function parseRepositoryId(rawRepoId: string): bigint {
  try {
    return fromApiId(rawRepoId);
  } catch {
    throw new ValidationError("Invalid repository ID");
  }
}

/**
 * Registers `/api/v1` dashboard routes, protected by the shared `requireSession` preHandler hook.
 */
export const v1StatsRoutes: FastifyPluginAsyncZod<V1StatsRoutesOptions> = async (app, options) => {
  await Promise.resolve();
  const nowFn = options.now ?? (() => new Date());

  app.addHook("preHandler", createRequireSessionHook(options.sessionStore, options.authenticate));

  const requireDb = (): PrismaClient => {
    if (options.db === undefined) {
      throw new UpstreamError("Persistence dependency not configured");
    }
    return options.db;
  };

  app.get(
    "/api/v1/me",
    {
      config: { rateLimit: API_V1_ROUTE_RATE_LIMIT },
      schema: {
        response: {
          200: meResponseSchema,
        },
      },
    },
    (request) => {
      const session = getAuthenticatedSession(request);
      return {
        login: session.login,
        avatarUrl: session.avatarUrl,
        repoCount: session.repoIds.length,
      };
    },
  );

  app.get(
    "/api/v1/repositories",
    {
      config: { rateLimit: API_V1_ROUTE_RATE_LIMIT },
      schema: {
        querystring: dateRangeQuerySchema,
        response: {
          200: repositoriesResponseSchema,
        },
      },
    },
    async (request) => {
      const session = getAuthenticatedSession(request);
      const db = requireDb();
      const { from, to } = resolveDateRange(request.query, nowFn());

      const items = await stats.listRepositories(db, {
        accessibleRepoIds: session.repoIds,
        from,
        to,
      });

      return { items };
    },
  );

  app.get(
    "/api/v1/repositories/:repoId/summary",
    {
      config: { rateLimit: API_V1_ROUTE_RATE_LIMIT },
      schema: {
        params: repoIdParamsSchema,
        querystring: dateRangeQuerySchema,
        response: {
          200: repositorySummaryResponseSchema,
        },
      },
    },
    async (request) => {
      const session = getAuthenticatedSession(request);
      const db = requireDb();
      const repositoryId = parseRepositoryId(request.params.repoId);
      assertRepoAccess(session, repositoryId);
      const { from, to } = resolveDateRange(request.query, nowFn());

      const summary = await stats.getRepositorySummary(db, {
        repositoryId,
        from,
        to,
      });

      if (summary === null) {
        throw new NotFoundError("Repository not found");
      }

      return summary;
    },
  );

  app.get(
    "/api/v1/repositories/:repoId/timeseries",
    {
      config: { rateLimit: API_V1_ROUTE_RATE_LIMIT },
      schema: {
        params: repoIdParamsSchema,
        querystring: timeseriesQuerySchema,
        response: {
          200: timeseriesResponseSchema,
        },
      },
    },
    async (request) => {
      const session = getAuthenticatedSession(request);
      const db = requireDb();
      const repositoryId = parseRepositoryId(request.params.repoId);
      assertRepoAccess(session, repositoryId);
      const { from, to } = resolveDateRange(request.query, nowFn());

      if (request.query.metric === "latency") {
        const points = await stats.getLatencyTimeseries(db, { repositoryId, from, to });
        return {
          metric: "latency" as const,
          granularity: request.query.granularity,
          points,
        };
      }

      if (request.query.metric === "usage") {
        const points = await stats.getUsageTimeseries(db, { repositoryId, from, to });
        return {
          metric: "usage" as const,
          granularity: request.query.granularity,
          points,
        };
      }

      const points = await stats.getRiskTimeseries(db, { repositoryId, from, to });
      return {
        metric: "risk" as const,
        granularity: request.query.granularity,
        points,
      };
    },
  );

  app.get(
    "/api/v1/repositories/:repoId/runs",
    {
      config: { rateLimit: API_V1_ROUTE_RATE_LIMIT },
      schema: {
        params: repoIdParamsSchema,
        querystring: runsListQuerySchema,
        response: {
          200: runsListResponseSchema,
        },
      },
    },
    async (request) => {
      const session = getAuthenticatedSession(request);
      const db = requireDb();
      const repositoryId = parseRepositoryId(request.params.repoId);
      assertRepoAccess(session, repositoryId);

      let cursor: stats.RunCursor | undefined;
      if (request.query.cursor !== undefined) {
        const decoded = stats.decodeRunCursor(request.query.cursor);
        if (decoded === null) {
          throw new ValidationError("Invalid pagination cursor");
        }
        cursor = decoded;
      }

      return stats.listRepositoryRuns(db, {
        repositoryId,
        status: request.query.status,
        level: request.query.level,
        cursor,
        limit: request.query.limit,
      });
    },
  );

  app.get(
    "/api/v1/runs/:runId",
    {
      config: { rateLimit: API_V1_ROUTE_RATE_LIMIT },
      schema: {
        params: runIdParamsSchema,
        response: {
          200: runDetailResponseSchema,
        },
      },
    },
    async (request) => {
      const session = getAuthenticatedSession(request);
      const db = requireDb();

      const detail = await stats.getRunDetail(db, request.params.runId);
      if (detail === null) {
        throw new NotFoundError("Run not found");
      }

      assertRepoAccess(session, parseRepositoryId(detail.repositoryId));

      return {
        id: detail.id,
        status: detail.status,
        skipReason: detail.skipReason,
        attempt: detail.attempt,
        pullRequest: detail.pullRequest,
        headSha: detail.headSha,
        baseSha: detail.baseSha,
        timings: detail.timings,
        assessment: detail.assessment,
        impact: detail.impact,
        usage: detail.usage,
      };
    },
  );
};
