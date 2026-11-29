import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { type AppConfig, UnauthorizedError, UpstreamError } from "@pra/shared";
import { AUTH_ROUTE_RATE_LIMIT } from "../plugins/rate-limit.js";
import {
  computeCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
  type GitHubOAuthClient,
} from "./github-oauth.js";
import { OAUTH_COOKIE_NAME, SESSION_COOKIE_NAME, type SessionStore } from "./session-store.js";

const OAUTH_COOKIE_TTL_SECONDS = 600;
const SECONDS_PER_HOUR = 3600;

const oauthCookiePayloadSchema = z.object({
  state: z.string().min(1),
  codeVerifier: z.string().min(1),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
});

export interface AuthRoutesOptions {
  config: AppConfig;
  oauthClient: GitHubOAuthClient;
  sessionStore?: SessionStore | undefined;
}

/**
 * Derives a cookie-signing key from the GitHub OAuth client secret so signed
 * OAuth state cookies remain verifiable across process restarts without extra env vars.
 */
export function deriveCookieSecret(clientSecret: string): string {
  return createHmac("sha256", clientSecret).update("pra-oauth-cookie-v1").digest("hex");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

const SESSION_COOKIE_OPTIONS = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
};

const OAUTH_COOKIE_OPTIONS = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  signed: true,
  maxAge: OAUTH_COOKIE_TTL_SECONDS,
};

/**
 * Registers GitHub OAuth login, callback, and logout routes.
 */
export const authRoutes: FastifyPluginAsyncZod<AuthRoutesOptions> = async (app, options) => {
  await Promise.resolve();
  const expectedOrigin = new URL(options.config.PUBLIC_BASE_URL).origin;
  const sessionTtlSeconds = options.config.SESSION_TTL_HOURS * SECONDS_PER_HOUR;

  const requireSessionStore = (): SessionStore => {
    if (options.sessionStore === undefined) {
      throw new UpstreamError("Session store not configured");
    }
    return options.sessionStore;
  };

  app.get(
    "/auth/github/login",
    { config: { rateLimit: AUTH_ROUTE_RATE_LIMIT } },
    async (_request, reply) => {
      const state = generateOAuthState();
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = computeCodeChallenge(codeVerifier);

      const payload = JSON.stringify({ state, codeVerifier });
      reply.setCookie(OAUTH_COOKIE_NAME, payload, OAUTH_COOKIE_OPTIONS);

      const authorizeUrl = options.oauthClient.buildAuthorizeUrl({ state, codeChallenge });
      return reply.redirect(authorizeUrl);
    },
  );

  app.get(
    "/auth/github/callback",
    {
      config: { rateLimit: AUTH_ROUTE_RATE_LIMIT },
      schema: {
        querystring: callbackQuerySchema,
      },
    },
    async (request, reply) => {
      reply.clearCookie(OAUTH_COOKIE_NAME, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
      });

      const { code, state } = request.query;
      if (code === undefined || state === undefined) {
        throw new UnauthorizedError("Missing OAuth callback parameters");
      }

      const signedCookie = request.cookies[OAUTH_COOKIE_NAME];
      if (signedCookie === undefined) {
        throw new UnauthorizedError("Missing OAuth state cookie");
      }

      const unsigned = request.unsignCookie(signedCookie);
      if (!unsigned.valid) {
        throw new UnauthorizedError("Invalid OAuth state cookie");
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(unsigned.value);
      } catch {
        throw new UnauthorizedError("Malformed OAuth state cookie");
      }

      const parsedCookie = oauthCookiePayloadSchema.safeParse(parsedJson);
      if (!parsedCookie.success) {
        throw new UnauthorizedError("Malformed OAuth state cookie");
      }

      if (!timingSafeStringEqual(state, parsedCookie.data.state)) {
        throw new UnauthorizedError("OAuth state mismatch");
      }

      const user = await options.oauthClient.exchangeCodeAndFetchUser({
        code,
        codeVerifier: parsedCookie.data.codeVerifier,
      });

      const sessionStore = requireSessionStore();
      const sessionId = await sessionStore.create(
        {
          userId: user.userId,
          login: user.login,
          avatarUrl: user.avatarUrl,
          repoIds: user.repoIds,
        },
        sessionTtlSeconds,
      );

      reply.setCookie(SESSION_COOKIE_NAME, sessionId, {
        ...SESSION_COOKIE_OPTIONS,
        maxAge: sessionTtlSeconds,
      });

      request.log.info(
        {
          event: "auth.login",
          userId: user.userId,
          login: user.login,
          repoCount: user.repoIds.length,
        },
        "Dashboard user logged in",
      );

      return reply.redirect("/");
    },
  );

  app.post(
    "/auth/logout",
    { config: { rateLimit: AUTH_ROUTE_RATE_LIMIT } },
    async (request, reply) => {
      const originHeader = request.headers.origin;
      if (originHeader === undefined || originHeader !== expectedOrigin) {
        throw new UnauthorizedError("Invalid request origin");
      }

      const sessionId = request.cookies[SESSION_COOKIE_NAME];
      if (sessionId !== undefined && options.sessionStore !== undefined) {
        await options.sessionStore.delete(sessionId);
      }

      reply.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);
      request.log.info({ event: "auth.logout" }, "Dashboard user logged out");

      return reply.code(204).send();
    },
  );
};
