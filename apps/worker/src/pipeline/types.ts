import type { AnalysisSignals, DiffFile, ImpactResult, ModuleGraph } from "@pra/analyzer";
import type { DbClient } from "@pra/db";
import type {
  ExtractTarballResult,
  GithubDiffResult,
  GithubInstallationClient,
  GithubPullFile,
} from "@pra/github";
import type { RiskScorer, ScoreResult, ValidatedRiskAssessment } from "@pra/llm";
import type { Logger, MetricsRegistry } from "@pra/shared";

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
  pullRequestTitle?: string | undefined;
  pullRequestAuthor?: string | undefined;
  baseRef?: string | undefined;
  headRef?: string | undefined;
  maxDiffBytes: number;
  maxTarballMb?: number | undefined;
  maxGraphFiles?: number | undefined;
  impactMaxDepth?: number | undefined;
  impactMaxNodes?: number | undefined;
  maxSurfaceFiles?: number | undefined;
  maxSurfaceFileBytes?: number | undefined;
  llmMaxInputTokens?: number | undefined;
  dailyTokenBudget?: number | undefined;
  publicBaseUrl?: string | undefined;
  startedAt?: Date | undefined;
  isPullRequestClosed?: boolean | undefined;
  db?: DbClient | undefined;
  githubClient: GithubInstallationClient;
  riskScorer?: RiskScorer | undefined;
  now?: (() => Date) | undefined;
  logger: Logger;
  metrics?: MetricsRegistry | undefined;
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
  riskAssessment?: ValidatedRiskAssessment | undefined;
  scoreResult?: ScoreResult | undefined;
  evidenceTruncated?: boolean | undefined;
  diffOnlyMode: boolean;
  diffOnlyReason?: string | undefined;
  commentId?: bigint | undefined;
  skippedStages: StageName[];
}

export interface PipelineStage {
  readonly name: StageName;
  run(ctx: PipelineContext): Promise<StageOutcome>;
}
