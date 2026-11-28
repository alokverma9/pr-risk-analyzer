import type { DbClient } from "../client.js";
import type { Repository } from "../generated/prisma/client.js";

export interface UpsertRepositoryInput {
  id: bigint;
  installationId: bigint;
  fullName: string;
  defaultBranch: string;
  isPrivate: boolean;
  isActive?: boolean | undefined;
  dailyTokenBudget?: number | null | undefined;
}

/**
 * Creates or updates a repository record linked to a GitHub App installation.
 */
export async function upsert(db: DbClient, input: UpsertRepositoryInput): Promise<Repository> {
  return db.repository.upsert({
    where: { id: input.id },
    create: {
      id: input.id,
      installationId: input.installationId,
      fullName: input.fullName,
      defaultBranch: input.defaultBranch,
      isPrivate: input.isPrivate,
      isActive: input.isActive ?? true,
      dailyTokenBudget: input.dailyTokenBudget ?? null,
    },
    update: {
      installationId: input.installationId,
      fullName: input.fullName,
      defaultBranch: input.defaultBranch,
      isPrivate: input.isPrivate,
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.dailyTokenBudget !== undefined ? { dailyTokenBudget: input.dailyTokenBudget } : {}),
    },
  });
}

/**
 * Deactivates a repository when removed from an installation.
 * Returns true if a repository row was updated.
 */
export async function deactivate(db: DbClient, id: bigint): Promise<boolean> {
  const result = await db.repository.updateMany({
    where: { id },
    data: { isActive: false },
  });

  return result.count > 0;
}

/**
 * Deactivates multiple repositories in one query; returns the number of updated rows.
 */
export async function deactivateMany(db: DbClient, ids: readonly bigint[]): Promise<number> {
  if (ids.length === 0) {
    return 0;
  }

  const result = await db.repository.updateMany({
    where: { id: { in: [...ids] } },
    data: { isActive: false },
  });

  return result.count;
}

/**
 * Fetches a repository by its GitHub repository ID.
 */
export async function findById(db: DbClient, id: bigint): Promise<Repository | null> {
  return db.repository.findUnique({ where: { id } });
}
