import type { AnalysisSignals, DiffFile, ImpactResult, ModuleGraph } from "@pra/analyzer";
import type { DbClient } from "@pra/db";
import type {
  ExtractTarballResult,
  GithubDiffResult,
  GithubInstallationClient,
  GithubPullFile,
} from "@pra/github";
import type { Logger } from "@pra/shared";

export const STAGE_NAMES = [
  "fetch_diff",
  "fetch_repo",
  "parse_graph",
  "impact",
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
  maxTarballMb?: number | undefined;
  maxGraphFiles?: number | undefined;
  impactMaxDepth?: number | undefined;
  impactMaxNodes?: number | undefined;
  maxSurfaceFiles?: number | undefined;
  maxSurfaceFileBytes?: number | undefined;
  db?: DbClient | undefined;
  githubClient: GithubInstallationClient;
  logger: Logger;
  signal: AbortSignal;
  diff?: GithubDiffResult | undefined;
  pullFiles?: GithubPullFile[] | undefined;
  parsedDiffFiles?: DiffFile[] | undefined;
  ignoredDiffFileCount?: number | undefined;
  repoTempDir?: string | undefined;
  extractedRepo?: ExtractTarballResult | undefined;
  moduleGraph?: ModuleGraph | undefined;
  impactResult?: ImpactResult | undefined;
  signals?: AnalysisSignals | undefined;
  diffOnlyMode: boolean;
  diffOnlyReason?: string | undefined;
  skippedStages: StageName[];
}

export interface PipelineStage {
  readonly name: StageName;
  run(ctx: PipelineContext): Promise<StageOutcome>;
}
