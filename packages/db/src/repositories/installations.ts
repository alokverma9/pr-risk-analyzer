import type { DbClient } from "../client.js";
import type { Installation, InstallationStatus } from "../generated/prisma/client.js";

export interface UpsertInstallationInput {
  id: bigint;
  accountLogin: string;
  accountType: string;
  status?: InstallationStatus | undefined;
}

export interface SetInstallationStatusInput {
  id: bigint;
  status: InstallationStatus;
}

/**
 * Creates or updates a GitHub App installation record.
 */
export async function upsert(db: DbClient, input: UpsertInstallationInput): Promise<Installation> {
  return db.installation.upsert({
    where: { id: input.id },
    create: {
      id: input.id,
      accountLogin: input.accountLogin,
      accountType: input.accountType,
      status: input.status ?? "active",
    },
    update: {
      accountLogin: input.accountLogin,
      accountType: input.accountType,
      ...(input.status !== undefined ? { status: input.status } : {}),
    },
  });
}

/**
 * Updates an existing installation's status (active, suspended, deleted).
 * Returns null if no installation row exists for the given ID.
 */
export async function setStatus(
  db: DbClient,
  input: SetInstallationStatusInput,
): Promise<Installation | null> {
  const updated = await db.installation.updateManyAndReturn({
    where: { id: input.id },
    data: { status: input.status },
  });

  return updated[0] ?? null;
}

/**
 * Fetches an installation by its GitHub installation ID.
 */
export async function findById(db: DbClient, id: bigint): Promise<Installation | null> {
  return db.installation.findUnique({ where: { id } });
}
