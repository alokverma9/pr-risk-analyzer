import type { GithubDiffResult, GithubInstallationClient, GithubPullFile } from "@pra/github";
import type { Logger } from "@pra/shared";

export const STAGE_NAMES = [
  "fetch_diff",
  "fetch_repo",
  "parse_graph",
  "signals",
  "llm",
  "post_comment",
] as const;

export type StageName = (typeof STAGE_NAMES)[number];

export type StageOutcome = "completed" | "skipped";

export type StageTimings = Partial<Record<StageName, number>>;

export interface PipelineContext {
  runId: string;
  repositoryId: bigint;
  installationId: bigint;
  owner: string;
  repo: string;
  pullNumber: number;
  baseSha: string;
  headSha: string;
  maxDiffBytes: number;
  githubClient: GithubInstallationClient;
  logger: Logger;
  signal: AbortSignal;
  diff?: GithubDiffResult | undefined;
  pullFiles?: GithubPullFile[] | undefined;
  skippedStages: StageName[];
}

export interface PipelineStage {
  readonly name: StageName;
  run(ctx: PipelineContext): Promise<StageOutcome>;
}
