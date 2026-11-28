import { DEFAULT_IMPACT_MAX_NODES } from "@pra/shared";
import type { DbClient } from "../client.js";

export interface ImpactFindingInput {
  changedFile: string;
  impactedFile: string;
  depth: number;
  isTest: boolean;
}

export interface ReplaceImpactFindingsInput {
  runId: string;
  findings: readonly ImpactFindingInput[];
  maxNodes?: number | undefined;
}

/**
 * Replaces all `impact_findings` rows for a run idempotently, capped at `maxNodes`.
 */
export async function replaceForRun(
  db: DbClient,
  input: ReplaceImpactFindingsInput,
): Promise<number> {
  const maxNodes = input.maxNodes ?? DEFAULT_IMPACT_MAX_NODES;
  const capped = input.findings.slice(0, maxNodes);

  await db.$transaction(async (tx) => {
    await tx.impactFinding.deleteMany({
      where: { runId: input.runId },
    });

    if (capped.length > 0) {
      await tx.impactFinding.createMany({
        data: capped.map((item) => ({
          runId: input.runId,
          changedFile: item.changedFile,
          impactedFile: item.impactedFile,
          depth: item.depth,
          isTest: item.isTest,
        })),
      });
    }
  });

  return capped.length;
}
