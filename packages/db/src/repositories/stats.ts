import { type DbClient, toApiId } from "../client.js";
import {
  Prisma,
  type LlmCallStatus,
  type RiskLevel,
  type RunStatus,
  type SkipReason,
} from "../generated/prisma/client.js";

export interface RepositoryListItem {
  id: string;
  fullName: string;
  isPrivate: boolean;
  runs30d: number;
  avgScore30d: number | null;
  costUsd30d: number;
  lastRunAt: string | null;
}

export interface RepositorySummary {
  repository: {
    id: string;
    fullName: string;
  };
  range: {
    from: string;
    to: string;
  };
  runs: {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    superseded: number;
  };
  latencyMs: {
    queueWaitP50: number | null;
    queueWaitP95: number | null;
    durationP50: number | null;
    durationP95: number | null;
  };
  tokens: {
    input: number;
    output: number;
    costUsd: number;
  };
  risk: {
    avgScore: number | null;
    distribution: {
      low: number;
      medium: number;
      high: number;
      critical: number;
    };
  };
}

export type TimeseriesMetric = "latency" | "usage" | "risk";
export type TimeseriesGranularity = "day";

export interface LatencyTimeseriesPoint {
  ts: string;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface UsageTimeseriesPoint {
  ts: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface RiskTimeseriesPoint {
  ts: string;
  avgScore: number | null;
  runs: number;
}

export interface RepositoryRunListItem {
  id: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  status: RunStatus;
  score: number | null;
  level: RiskLevel | null;
  durationMs: number | null;
  queueWaitMs: number | null;
  costUsd: number;
  queuedAt: string;
}

export interface RepositoryRunsPage {
  items: RepositoryRunListItem[];
  nextCursor: string | null;
}

export interface RunDetail {
  id: string;
  repositoryId: string;
  status: RunStatus;
  skipReason: SkipReason | null;
  attempt: number;
  pullRequest: {
    number: number;
    title: string;
    url: string;
  };
  headSha: string;
  baseSha: string;
  timings: {
    queueWaitMs: number | null;
    durationMs: number | null;
    stages: Record<string, number>;
  };
  assessment: {
    score: number;
    level: RiskLevel;
    confidence: number;
    summary: string;
    categories: unknown;
    reasons: unknown;
    recommendations: unknown;
    truncated: boolean;
    promptVersion: string;
    model: string;
  } | null;
  impact: {
    truncated: boolean;
    items: Array<{
      changedFile: string;
      impactedFile: string;
      depth: number;
      isTest: boolean;
    }>;
  };
  usage: Array<{
    attempt: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    latencyMs: number;
    status: LlmCallStatus;
  }>;
}

export interface RunCursor {
  queuedAt: string;
  id: string;
}

export function encodeRunCursor(cursor: RunCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeRunCursor(encoded: string): RunCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "queuedAt" in parsed &&
      "id" in parsed &&
      typeof (parsed as { queuedAt: unknown }).queuedAt === "string" &&
      typeof (parsed as { id: unknown }).id === "string"
    ) {
      const date = new Date((parsed as { queuedAt: string }).queuedAt);
      if (Number.isNaN(date.getTime())) {
        return null;
      }
      return {
        queuedAt: date.toISOString(),
        id: (parsed as { id: string }).id,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = typeof value === "bigint" ? Number(value) : Number(value);
  return Number.isFinite(num) ? num : null;
}

function roundTo(value: number | null, decimals: number): number | null {
  if (value === null) {
    return null;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Lists repositories with 30-day (or custom range) run count, average risk score,
 * LLM cost, and latest run timestamp.
 */
export async function listRepositories(
  db: DbClient,
  input: {
    accessibleRepoIds?: readonly bigint[] | undefined;
    from: Date;
    to: Date;
  },
): Promise<RepositoryListItem[]> {
  if (input.accessibleRepoIds !== undefined && input.accessibleRepoIds.length === 0) {
    return [];
  }

  const repoFilter =
    input.accessibleRepoIds !== undefined
      ? Prisma.sql`AND r.id IN (${Prisma.join([...input.accessibleRepoIds])})`
      : Prisma.empty;

  const rows = await db.$queryRaw<
    Array<{
      id: bigint;
      full_name: string;
      is_private: boolean;
      runs_count: bigint;
      avg_score: string | number | null;
      cost_usd: string | number | null;
      last_run_at: Date | null;
    }>
  >(Prisma.sql`
    SELECT
      r.id,
      r.full_name,
      r.is_private,
      COALESCE(run_agg.runs_count, 0)::bigint AS runs_count,
      run_agg.avg_score,
      COALESCE(usage_agg.cost_usd, 0)::double precision AS cost_usd,
      run_agg.last_run_at
    FROM repositories r
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*)::bigint AS runs_count,
        AVG(ra.score)::double precision AS avg_score,
        MAX(ar.queued_at) AS last_run_at
      FROM analysis_runs ar
      LEFT JOIN risk_assessments ra ON ra.run_id = ar.id
      WHERE ar.repository_id = r.id
        AND ar.queued_at >= ${input.from}
        AND ar.queued_at < ${input.to}
    ) run_agg ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(u.cost_usd), 0)::double precision AS cost_usd
      FROM llm_usage u
      WHERE u.repository_id = r.id
        AND u.created_at >= ${input.from}
        AND u.created_at < ${input.to}
    ) usage_agg ON true
    WHERE r.is_active = true
      ${repoFilter}
    ORDER BY run_agg.last_run_at DESC NULLS LAST, r.full_name ASC
  `);

  return rows.map((row) => ({
    id: toApiId(row.id),
    fullName: row.full_name,
    isPrivate: row.is_private,
    runs30d: Number(row.runs_count),
    avgScore30d: roundTo(toFiniteNumber(row.avg_score), 1),
    costUsd30d: roundTo(toFiniteNumber(row.cost_usd), 6) ?? 0,
    lastRunAt: row.last_run_at !== null ? row.last_run_at.toISOString() : null,
  }));
}

/**
 * Computes summary metrics (run counts, latency percentiles, token/cost totals,
 * and risk distribution) for a single repository over `[from, to)`.
 */
export async function getRepositorySummary(
  db: DbClient,
  input: {
    repositoryId: bigint;
    from: Date;
    to: Date;
  },
): Promise<RepositorySummary | null> {
  const repo = await db.repository.findUnique({
    where: { id: input.repositoryId },
    select: { id: true, fullName: true },
  });

  if (repo === null) {
    return null;
  }

  const [runRows, usageRows, riskRows] = await Promise.all([
    db.$queryRaw<
      Array<{
        total: bigint;
        succeeded: bigint;
        failed: bigint;
        skipped: bigint;
        superseded: bigint;
        queue_wait_p50: number | null;
        queue_wait_p95: number | null;
        duration_p50: number | null;
        duration_p95: number | null;
      }>
    >(Prisma.sql`
      SELECT
        COUNT(*)::bigint AS total,
        COUNT(*) FILTER (WHERE status = 'succeeded')::bigint AS succeeded,
        COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
        COUNT(*) FILTER (WHERE status = 'skipped')::bigint AS skipped,
        COUNT(*) FILTER (WHERE status = 'superseded')::bigint AS superseded,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY queue_wait_ms)
          FILTER (WHERE status = 'succeeded' AND queue_wait_ms IS NOT NULL) AS queue_wait_p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY queue_wait_ms)
          FILTER (WHERE status = 'succeeded' AND queue_wait_ms IS NOT NULL) AS queue_wait_p95,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)
          FILTER (WHERE status = 'succeeded' AND duration_ms IS NOT NULL) AS duration_p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)
          FILTER (WHERE status = 'succeeded' AND duration_ms IS NOT NULL) AS duration_p95
      FROM analysis_runs
      WHERE repository_id = ${input.repositoryId}
        AND queued_at >= ${input.from}
        AND queued_at < ${input.to}
    `),
    db.$queryRaw<
      Array<{
        input_tokens: bigint;
        output_tokens: bigint;
        cost_usd: string | number | null;
      }>
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
        COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
        COALESCE(SUM(cost_usd), 0)::double precision AS cost_usd
      FROM llm_usage
      WHERE repository_id = ${input.repositoryId}
        AND created_at >= ${input.from}
        AND created_at < ${input.to}
    `),
    db.$queryRaw<
      Array<{
        avg_score: number | null;
        low: bigint;
        medium: bigint;
        high: bigint;
        critical: bigint;
      }>
    >(Prisma.sql`
      SELECT
        AVG(ra.score)::double precision AS avg_score,
        COUNT(*) FILTER (WHERE ra.level = 'low')::bigint AS low,
        COUNT(*) FILTER (WHERE ra.level = 'medium')::bigint AS medium,
        COUNT(*) FILTER (WHERE ra.level = 'high')::bigint AS high,
        COUNT(*) FILTER (WHERE ra.level = 'critical')::bigint AS critical
      FROM analysis_runs ar
      INNER JOIN risk_assessments ra ON ra.run_id = ar.id
      WHERE ar.repository_id = ${input.repositoryId}
        AND ar.queued_at >= ${input.from}
        AND ar.queued_at < ${input.to}
    `),
  ]);

  const runAgg = runRows[0];
  const usageAgg = usageRows[0];
  const riskAgg = riskRows[0];

  return {
    repository: {
      id: toApiId(repo.id),
      fullName: repo.fullName,
    },
    range: {
      from: formatUtcDate(input.from),
      to: formatUtcDate(input.to),
    },
    runs: {
      total: Number(runAgg?.total ?? 0n),
      succeeded: Number(runAgg?.succeeded ?? 0n),
      failed: Number(runAgg?.failed ?? 0n),
      skipped: Number(runAgg?.skipped ?? 0n),
      superseded: Number(runAgg?.superseded ?? 0n),
    },
    latencyMs: {
      queueWaitP50: roundTo(toFiniteNumber(runAgg?.queue_wait_p50), 1),
      queueWaitP95: roundTo(toFiniteNumber(runAgg?.queue_wait_p95), 1),
      durationP50: roundTo(toFiniteNumber(runAgg?.duration_p50), 1),
      durationP95: roundTo(toFiniteNumber(runAgg?.duration_p95), 1),
    },
    tokens: {
      input: Number(usageAgg?.input_tokens ?? 0n),
      output: Number(usageAgg?.output_tokens ?? 0n),
      costUsd: roundTo(toFiniteNumber(usageAgg?.cost_usd), 6) ?? 0,
    },
    risk: {
      avgScore: roundTo(toFiniteNumber(riskAgg?.avg_score), 1),
      distribution: {
        low: Number(riskAgg?.low ?? 0n),
        medium: Number(riskAgg?.medium ?? 0n),
        high: Number(riskAgg?.high ?? 0n),
        critical: Number(riskAgg?.critical ?? 0n),
      },
    },
  };
}

/**
 * Returns daily latency (`p50Ms`, `p95Ms`) timeseries points for a repository.
 */
export async function getLatencyTimeseries(
  db: DbClient,
  input: { repositoryId: bigint; from: Date; to: Date },
): Promise<LatencyTimeseriesPoint[]> {
  const rows = await db.$queryRaw<
    Array<{
      day: Date;
      p50_ms: number | null;
      p95_ms: number | null;
    }>
  >(Prisma.sql`
    SELECT
      date_trunc('day', queued_at AT TIME ZONE 'UTC') AS day,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms + COALESCE(queue_wait_ms, 0)) AS p50_ms,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms + COALESCE(queue_wait_ms, 0)) AS p95_ms
    FROM analysis_runs
    WHERE repository_id = ${input.repositoryId}
      AND status = 'succeeded'
      AND duration_ms IS NOT NULL
      AND queued_at >= ${input.from}
      AND queued_at < ${input.to}
    GROUP BY 1
    ORDER BY 1 ASC
  `);

  return rows.map((row) => ({
    ts: formatUtcDate(row.day),
    p50Ms: roundTo(toFiniteNumber(row.p50_ms), 1),
    p95Ms: roundTo(toFiniteNumber(row.p95_ms), 1),
  }));
}

/**
 * Returns daily LLM token & cost timeseries points for a repository.
 */
export async function getUsageTimeseries(
  db: DbClient,
  input: { repositoryId: bigint; from: Date; to: Date },
): Promise<UsageTimeseriesPoint[]> {
  const rows = await db.$queryRaw<
    Array<{
      day: Date;
      input_tokens: bigint;
      output_tokens: bigint;
      cost_usd: string | number | null;
    }>
  >(Prisma.sql`
    SELECT
      date_trunc('day', created_at AT TIME ZONE 'UTC') AS day,
      COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
      COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
      COALESCE(SUM(cost_usd), 0)::double precision AS cost_usd
    FROM llm_usage
    WHERE repository_id = ${input.repositoryId}
      AND created_at >= ${input.from}
      AND created_at < ${input.to}
    GROUP BY 1
    ORDER BY 1 ASC
  `);

  return rows.map((row) => ({
    ts: formatUtcDate(row.day),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    costUsd: roundTo(toFiniteNumber(row.cost_usd), 6) ?? 0,
  }));
}

/**
 * Returns daily average risk score and assessed run count timeseries points.
 */
export async function getRiskTimeseries(
  db: DbClient,
  input: { repositoryId: bigint; from: Date; to: Date },
): Promise<RiskTimeseriesPoint[]> {
  const rows = await db.$queryRaw<
    Array<{
      day: Date;
      avg_score: number | null;
      runs: bigint;
    }>
  >(Prisma.sql`
    SELECT
      date_trunc('day', ar.queued_at AT TIME ZONE 'UTC') AS day,
      AVG(ra.score)::double precision AS avg_score,
      COUNT(*)::bigint AS runs
    FROM analysis_runs ar
    INNER JOIN risk_assessments ra ON ra.run_id = ar.id
    WHERE ar.repository_id = ${input.repositoryId}
      AND ar.queued_at >= ${input.from}
      AND ar.queued_at < ${input.to}
    GROUP BY 1
    ORDER BY 1 ASC
  `);

  return rows.map((row) => ({
    ts: formatUtcDate(row.day),
    avgScore: roundTo(toFiniteNumber(row.avg_score), 1),
    runs: Number(row.runs),
  }));
}

/**
 * Lists analysis runs for a repository using keyset cursor pagination (`queuedAt, id`).
 */
export async function listRepositoryRuns(
  db: DbClient,
  input: {
    repositoryId: bigint;
    status?: RunStatus | undefined;
    level?: RiskLevel | undefined;
    cursor?: RunCursor | undefined;
    limit: number;
  },
): Promise<RepositoryRunsPage> {
  const take = Math.min(Math.max(input.limit, 1), 100);
  const statusFilter =
    input.status !== undefined
      ? Prisma.sql`AND ar.status = ${input.status}::"RunStatus"`
      : Prisma.empty;
  const levelFilter =
    input.level !== undefined
      ? Prisma.sql`AND ra.level = ${input.level}::"RiskLevel"`
      : Prisma.empty;
  const cursorFilter =
    input.cursor !== undefined
      ? Prisma.sql`AND (ar.queued_at, ar.id) < (${new Date(input.cursor.queuedAt)}, ${input.cursor.id}::uuid)`
      : Prisma.empty;

  const rows = await db.$queryRaw<
    Array<{
      id: string;
      pr_number: number;
      pr_title: string;
      head_sha: string;
      status: RunStatus;
      score: number | null;
      level: RiskLevel | null;
      duration_ms: number | null;
      queue_wait_ms: number | null;
      cost_usd: string | number | null;
      queued_at: Date;
    }>
  >(Prisma.sql`
    SELECT
      ar.id,
      pr.number AS pr_number,
      pr.title AS pr_title,
      ar.head_sha,
      ar.status,
      ra.score,
      ra.level,
      ar.duration_ms,
      ar.queue_wait_ms,
      COALESCE(usage_agg.cost_usd, 0)::double precision AS cost_usd,
      ar.queued_at
    FROM analysis_runs ar
    INNER JOIN pull_requests pr ON pr.id = ar.pull_request_id
    LEFT JOIN risk_assessments ra ON ra.run_id = ar.id
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(u.cost_usd), 0)::double precision AS cost_usd
      FROM llm_usage u
      WHERE u.run_id = ar.id
    ) usage_agg ON true
    WHERE ar.repository_id = ${input.repositoryId}
      ${statusFilter}
      ${levelFilter}
      ${cursorFilter}
    ORDER BY ar.queued_at DESC, ar.id DESC
    LIMIT ${take + 1}
  `);

  const hasMore = rows.length > take;
  const pageRows = hasMore ? rows.slice(0, take) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map((row) => ({
      id: row.id,
      prNumber: row.pr_number,
      prTitle: row.pr_title,
      headSha: row.head_sha,
      status: row.status,
      score: row.score,
      level: row.level,
      durationMs: row.duration_ms,
      queueWaitMs: row.queue_wait_ms,
      costUsd: roundTo(toFiniteNumber(row.cost_usd), 6) ?? 0,
      queuedAt: row.queued_at.toISOString(),
    })),
    nextCursor:
      hasMore && lastRow !== undefined
        ? encodeRunCursor({ queuedAt: lastRow.queued_at.toISOString(), id: lastRow.id })
        : null,
  };
}

/**
 * Fetches full detail for a single analysis run including assessment, impact, and LLM usage.
 */
export async function getRunDetail(db: DbClient, runId: string): Promise<RunDetail | null> {
  const run = await db.analysisRun.findUnique({
    where: { id: runId },
    include: {
      pullRequest: {
        include: {
          repository: {
            select: {
              id: true,
              fullName: true,
            },
          },
        },
      },
      assessment: true,
      impact: {
        orderBy: [{ depth: "asc" }, { impactedFile: "asc" }],
      },
      usage: {
        orderBy: { attempt: "asc" },
      },
    },
  });

  if (run === null) {
    return null;
  }

  const rawStageTimings =
    run.stageTimings !== null &&
    typeof run.stageTimings === "object" &&
    !Array.isArray(run.stageTimings)
      ? (run.stageTimings as Record<string, unknown>)
      : {};
  const stages: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawStageTimings)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      stages[key] = value;
    }
  }

  const rawSignals =
    run.signals !== null && typeof run.signals === "object" && !Array.isArray(run.signals)
      ? (run.signals as Record<string, unknown>)
      : {};
  const impactSignal =
    rawSignals["impact"] !== null &&
    typeof rawSignals["impact"] === "object" &&
    !Array.isArray(rawSignals["impact"])
      ? (rawSignals["impact"] as Record<string, unknown>)
      : undefined;
  const impactTruncated =
    typeof impactSignal?.["truncated"] === "boolean"
      ? impactSignal["truncated"]
      : typeof rawSignals["impactTruncated"] === "boolean"
        ? rawSignals["impactTruncated"]
        : false;

  return {
    id: run.id,
    repositoryId: toApiId(run.repositoryId),
    status: run.status,
    skipReason: run.skipReason,
    attempt: run.attempt,
    pullRequest: {
      number: run.pullRequest.number,
      title: run.pullRequest.title,
      url: `https://github.com/${run.pullRequest.repository.fullName}/pull/${String(run.pullRequest.number)}`,
    },
    headSha: run.headSha,
    baseSha: run.baseSha,
    timings: {
      queueWaitMs: run.queueWaitMs,
      durationMs: run.durationMs,
      stages,
    },
    assessment:
      run.assessment !== null
        ? {
            score: run.assessment.score,
            level: run.assessment.level,
            confidence: Number(run.assessment.confidence),
            summary: run.assessment.summary,
            categories: run.assessment.categories,
            reasons: run.assessment.reasons,
            recommendations: run.assessment.recommendations,
            truncated: run.assessment.truncated,
            promptVersion: run.assessment.promptVersion,
            model: run.assessment.model,
          }
        : null,
    impact: {
      truncated: impactTruncated,
      items: run.impact.map((finding) => ({
        changedFile: finding.changedFile,
        impactedFile: finding.impactedFile,
        depth: finding.depth,
        isTest: finding.isTest,
      })),
    },
    usage: run.usage.map((entry) => ({
      attempt: entry.attempt,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      costUsd: Number(entry.costUsd),
      latencyMs: entry.latencyMs,
      status: entry.status,
    })),
  };
}
