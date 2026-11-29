import type { FastifyRequest } from "fastify";
import { NotFoundError, UnauthorizedError } from "@pra/shared";
import {
  type DashboardSession,
  SESSION_COOKIE_NAME,
  type SessionStore,
} from "../../auth/session-store.js";

const SESSION_SYMBOL = Symbol("dashboardSession");

type RequestWithSession = FastifyRequest & {
  [SESSION_SYMBOL]?: DashboardSession | undefined;
};

/**
 * Resolves and validates the dashboard session from the `__Host-session` cookie.
 * Throws `UnauthorizedError` (401) if missing, expired, or unknown.
 */
export async function resolveRequestSession(
  request: FastifyRequest,
  sessionStore: SessionStore | undefined,
): Promise<DashboardSession> {
  if (sessionStore === undefined) {
    throw new UnauthorizedError("Authentication required");
  }
  const sessionId = request.cookies[SESSION_COOKIE_NAME];
  if (sessionId === undefined || sessionId.length === 0) {
    throw new UnauthorizedError("Authentication required");
  }
  const session = await sessionStore.get(sessionId);
  if (session === null) {
    throw new UnauthorizedError("Authentication required");
  }
  return session;
}

/**
 * Creates a Fastify `preHandler` hook that enforces a valid dashboard session
 * on every `/api/v1` route.
 */
export function createRequireSessionHook(
  sessionStore: SessionStore | undefined,
  authenticateOverride?: (request: FastifyRequest) => Promise<DashboardSession>,
): (request: FastifyRequest) => Promise<void> {
  return async (request: FastifyRequest): Promise<void> => {
    const session =
      authenticateOverride !== undefined
        ? await authenticateOverride(request)
        : await resolveRequestSession(request, sessionStore);
    (request as RequestWithSession)[SESSION_SYMBOL] = session;
  };
}

/**
 * Retrieves the authenticated session attached by `requireSession`.
 */
export function getAuthenticatedSession(request: FastifyRequest): DashboardSession {
  const session = (request as RequestWithSession)[SESSION_SYMBOL];
  if (session === undefined) {
    throw new UnauthorizedError("Authentication required");
  }
  return session;
}

/**
 * Enforces per-repository access for the current session.
 * Throws `NotFoundError` (404) instead of 403 to prevent repository existence leaks.
 */
export function assertRepoAccess(session: DashboardSession, repositoryId: bigint): void {
  if (!session.repoIds.includes(repositoryId)) {
    throw new NotFoundError("Repository not found");
  }
}
