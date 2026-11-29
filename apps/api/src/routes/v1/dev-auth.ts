import { type AppConfig, UnauthorizedError } from "@pra/shared";

export interface DashboardSession {
  login: string;
  /** When `undefined` (dev stub only), all active repositories are visible. */
  accessibleRepoIds?: readonly bigint[] | undefined;
}

/**
 * Temporary Phase 10 dev-only auth stub (replaced by GitHub OAuth + Redis sessions in Phase 11).
 * Refuses unconditionally when `NODE_ENV === "production"`.
 */
export function resolveDevStubSession(nodeEnv: AppConfig["NODE_ENV"]): DashboardSession {
  if (nodeEnv === "production") {
    throw new UnauthorizedError("Authentication required");
  }
  return {
    login: "dev-stub",
    accessibleRepoIds: undefined,
  };
}
