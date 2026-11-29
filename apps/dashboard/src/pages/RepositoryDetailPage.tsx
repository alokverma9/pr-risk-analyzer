import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { RiskBadge, StatusBadge } from "../components/Badges.js";
import { Card } from "../components/Card.js";
import { DateRangePicker, type DatePreset } from "../components/DateRangePicker.js";
import { KpiCard } from "../components/KpiCard.js";
import { EmptyState, ErrorState, Skeleton } from "../components/States.js";
import { Table, type TableColumn } from "../components/Table.js";
import { ApiError, api, type RunListItem } from "../lib/api.js";
import { COPY, type RiskLevel } from "../lib/copy.js";
import {
  formatAbsoluteTime,
  formatDurationMs,
  formatInteger,
  formatRelativeTime,
  formatScore,
  formatUsd,
} from "../lib/format.js";
import { NotFoundPage } from "./NotFoundPage.js";

const RepoCharts = lazy(async () => {
  const mod = await import("../components/RepoCharts.js");
  return { default: mod.RepoCharts };
});

function defaultRange(): { from: string; to: string; preset: DatePreset } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const fromDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 30),
  );
  return { from: fromDate.toISOString().slice(0, 10), to, preset: "30" };
}

function scoreToRiskLevel(score: number | null): RiskLevel | null {
  if (score === null) {
    return null;
  }
  if (score >= 75) {
    return "critical";
  }
  if (score >= 50) {
    return "high";
  }
  if (score >= 25) {
    return "medium";
  }
  return "low";
}

/**
 * Repository detail page showing date-range KPIs, 4 charts, and recent runs.
 */
export function RepositoryDetailPage(): ReactNode {
  const { repoId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const fallback = defaultRange();

  const from = searchParams.get("from") ?? fallback.from;
  const to = searchParams.get("to") ?? fallback.to;
  const presetParam = searchParams.get("preset");
  const preset: DatePreset =
    presetParam === "7" || presetParam === "30" || presetParam === "90" || presetParam === "custom"
      ? presetParam
      : "30";

  const summaryQuery = useQuery({
    queryKey: ["repo-summary", repoId, from, to],
    queryFn: () => api.getRepositorySummary(repoId, { from, to }),
    enabled: repoId.length > 0,
  });

  const latencyQuery = useQuery({
    queryKey: ["repo-ts-latency", repoId, from, to],
    queryFn: () => api.getTimeseries(repoId, "latency", { from, to }),
    enabled: repoId.length > 0,
  });

  const usageQuery = useQuery({
    queryKey: ["repo-ts-usage", repoId, from, to],
    queryFn: () => api.getTimeseries(repoId, "usage", { from, to }),
    enabled: repoId.length > 0,
  });

  const riskQuery = useQuery({
    queryKey: ["repo-ts-risk", repoId, from, to],
    queryFn: () => api.getTimeseries(repoId, "risk", { from, to }),
    enabled: repoId.length > 0,
  });

  const runsQuery = useQuery({
    queryKey: ["repo-recent-runs", repoId],
    queryFn: () => api.getRepositoryRuns(repoId, { limit: 10 }),
    enabled: repoId.length > 0,
  });

  if (summaryQuery.error instanceof ApiError && summaryQuery.error.status === 404) {
    return <NotFoundPage />;
  }

  const runColumns: TableColumn<RunListItem>[] = [
    {
      key: "pr",
      header: COPY.runs.columns.pullRequest,
      render: (r) => (
        <Link
          to={`/runs/${r.id}`}
          className="font-medium text-[var(--link)] no-underline hover:underline"
        >
          #{String(r.prNumber)} {r.prTitle}
        </Link>
      ),
    },
    {
      key: "status",
      header: COPY.runs.columns.status,
      render: (r) => <StatusBadge status={r.status} />,
    },
    {
      key: "risk",
      header: COPY.runs.columns.risk,
      render: (r) => <RiskBadge level={r.level} score={r.score} />,
    },
    {
      key: "duration",
      header: COPY.runs.columns.duration,
      align: "right",
      render: (r) => formatDurationMs(r.durationMs),
    },
    {
      key: "cost",
      header: COPY.runs.columns.cost,
      align: "right",
      render: (r) => formatUsd(r.costUsd),
    },
    {
      key: "started",
      header: COPY.runs.columns.started,
      align: "right",
      render: (r) => (
        <span title={formatAbsoluteTime(r.queuedAt)} className="text-[var(--text-muted)]">
          {formatRelativeTime(r.queuedAt)}
        </span>
      ),
    },
  ];

  const summary = summaryQuery.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[24px] leading-8 font-semibold text-[var(--text)]">
            {summary?.repository.fullName ?? "Repository"}
          </h1>
        </div>
        <DateRangePicker
          from={from}
          to={to}
          preset={preset}
          onChange={(next) => {
            setSearchParams({ from: next.from, to: next.to, preset: next.preset });
          }}
        />
      </div>

      {summaryQuery.isError ? (
        <ErrorState
          error={summaryQuery.error}
          onRetry={() => {
            void summaryQuery.refetch();
          }}
        />
      ) : null}

      {summaryQuery.isPending ? (
        <div aria-busy="true" aria-label="Loading repository summary" className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, idx) => (
              <Skeleton key={idx} className="h-24 w-full" />
            ))}
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Skeleton className="h-72 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
        </div>
      ) : null}

      {summary !== undefined ? (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <KpiCard
              label={COPY.repoDetail.kpis.runs}
              value={formatInteger(summary.runs.total)}
              subLabel={`${formatInteger(summary.runs.succeeded)} succeeded · ${formatInteger(summary.runs.failed)} failed`}
              screenReaderText={`Total runs ${formatInteger(summary.runs.total)}, ${formatInteger(summary.runs.succeeded)} succeeded, ${formatInteger(summary.runs.failed)} failed.`}
            />
            <KpiCard
              label={COPY.repoDetail.kpis.medianLatency}
              value={formatDurationMs(summary.latencyMs.durationP50)}
              subLabel={`Queue ${formatDurationMs(summary.latencyMs.queueWaitP50)}`}
              screenReaderText={`Median latency ${formatDurationMs(summary.latencyMs.durationP50)}.`}
            />
            <KpiCard
              label={COPY.repoDetail.kpis.p95Latency}
              value={formatDurationMs(summary.latencyMs.durationP95)}
              subLabel={`Queue ${formatDurationMs(summary.latencyMs.queueWaitP95)}`}
              screenReaderText={`95th percentile latency ${formatDurationMs(summary.latencyMs.durationP95)}.`}
            />
            <KpiCard
              label={COPY.repoDetail.kpis.tokens}
              value={formatInteger(summary.tokens.input + summary.tokens.output)}
              subLabel={`${formatInteger(summary.tokens.input)} / ${formatInteger(summary.tokens.output)}`}
              screenReaderText={`Tokens ${formatInteger(summary.tokens.input)} input and ${formatInteger(summary.tokens.output)} output.`}
            />
            <KpiCard
              label={COPY.repoDetail.kpis.cost}
              value={formatUsd(summary.tokens.costUsd)}
              screenReaderText={`Total cost ${formatUsd(summary.tokens.costUsd)}.`}
            />
            <KpiCard
              label={COPY.repoDetail.kpis.avgRisk}
              value={formatScore(summary.risk.avgScore)}
              subLabel={
                scoreToRiskLevel(summary.risk.avgScore) !== null
                  ? COPY.riskLabels[scoreToRiskLevel(summary.risk.avgScore) ?? "low"]
                  : undefined
              }
              screenReaderText={`Average risk score ${formatScore(summary.risk.avgScore)}.`}
            />
          </div>

          {summary.runs.total === 0 ? (
            <EmptyState title={COPY.repoDetail.emptyTitle} body={COPY.repoDetail.emptyBody} />
          ) : (
            <Suspense fallback={<Skeleton className="h-72 w-full" />}>
              <RepoCharts
                latencyPoints={
                  latencyQuery.data?.metric === "latency" ? latencyQuery.data.points : []
                }
                usagePoints={usageQuery.data?.metric === "usage" ? usageQuery.data.points : []}
                riskPoints={riskQuery.data?.metric === "risk" ? riskQuery.data.points : []}
                distribution={summary.risk.distribution}
              />
            </Suspense>
          )}
        </>
      ) : null}

      <Card
        title="Recent analyses"
        actions={
          <Link
            to={`/repos/${repoId}/runs`}
            className="text-[13px] font-medium text-[var(--link)] no-underline hover:underline"
          >
            View all runs
          </Link>
        }
      >
        {runsQuery.isError ? (
          <ErrorState
            error={runsQuery.error}
            onRetry={() => {
              void runsQuery.refetch();
            }}
          />
        ) : runsQuery.isPending ? (
          <div aria-busy="true" className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : runsQuery.data.items.length === 0 ? (
          <EmptyState title={COPY.repoDetail.emptyTitle} body={COPY.repoDetail.emptyBody} />
        ) : (
          <Table
            ariaLabel="Recent analyses"
            columns={runColumns}
            rows={runsQuery.data.items}
            rowKey={(r) => r.id}
          />
        )}
      </Card>
    </div>
  );
}
