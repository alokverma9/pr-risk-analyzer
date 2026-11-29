import fastifyRateLimit, { type RateLimitOptions } from "@fastify/rate-limit";
import type { FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { ERROR_CODES, PROBLEM_TYPE_BASE_URL } from "@pra/shared";
import { SESSION_COOKIE_NAME } from "../auth/session-store.js";
import type { AppFastifyInstance } from "./error-handler.js";

export const RATE_LIMIT_TIME_WINDOW_MS = 60_000;
export const WEBHOOK_RATE_LIMIT_MAX = 600;
export const AUTH_RATE_LIMIT_MAX = 20;
export const API_V1_RATE_LIMIT_MAX = 300;

export interface RateLimitPluginOptions {
  redis?: Redis | undefined;
}

/**
 * Derives the per-session rate-limit key for `/api/v1/*` routes, falling back
 * to client IP for unauthenticated requests.
 */
export function apiV1RateLimitKeyGenerator(request: FastifyRequest): string {
  const sessionCookie = request.cookies[SESSION_COOKIE_NAME];
  if (typeof sessionCookie === "string" && sessionCookie.length > 0) {
    return `session:${sessionCookie}`;
  }
  return `ip:${request.ip}`;
}

export const WEBHOOK_ROUTE_RATE_LIMIT: RateLimitOptions = {
  max: WEBHOOK_RATE_LIMIT_MAX,
  timeWindow: RATE_LIMIT_TIME_WINDOW_MS,
};

export const AUTH_ROUTE_RATE_LIMIT: RateLimitOptions = {
  max: AUTH_RATE_LIMIT_MAX,
  timeWindow: RATE_LIMIT_TIME_WINDOW_MS,
};

export const API_V1_ROUTE_RATE_LIMIT: RateLimitOptions = {
  max: API_V1_RATE_LIMIT_MAX,
  timeWindow: RATE_LIMIT_TIME_WINDOW_MS,
  keyGenerator: apiV1RateLimitKeyGenerator,
};

/**
 * Registers `@fastify/rate-limit` directly on the root Fastify instance in opt-in
 * (`global: false`) mode with RFC 9457 `application/problem+json` 429 responses.
 */
export function registerRateLimit(
  app: AppFastifyInstance,
  options: RateLimitPluginOptions = {},
): void {
  void app.register(fastifyRateLimit, {
    global: false,
    skipOnError: true,
    ...(options.redis !== undefined ? { redis: options.redis } : {}),
    errorResponseBuilder: (request, context) => ({
      statusCode: 429,
      type: `${PROBLEM_TYPE_BASE_URL}#${ERROR_CODES.RATE_LIMITED}`,
      title: "Rate limit exceeded",
      status: 429,
      code: ERROR_CODES.RATE_LIMITED,
      requestId: request.id,
      detail: `Rate limit exceeded; retry after ${String(Math.ceil(context.ttl / 1000))} seconds`,
    }),
  });
}
