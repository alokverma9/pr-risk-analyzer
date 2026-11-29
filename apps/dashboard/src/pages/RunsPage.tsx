import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { RiskBadge, StatusBadge } from "../components/Badges.js";
import { Button } from "../components/Button.js";
import { EmptyState, ErrorState, Skeleton } from "../components/States.js";
import { Table, type TableColumn } from "../components/Table.js";
import { ApiError, api, type RunListItem } from "../lib/api.js";
import { COPY } from "../lib/copy.js";
import {
  formatAbsoluteTime,
  formatDurationMs,
  formatRelativeTime,
  formatUsd,
} from "../lib/format.js";
import { NotFoundPage } from "./NotFoundPage.js";

/**
 * Paginated runs list page with URL-synced status and risk level filters.
 */
export function RunsPage(): ReactNode {
  const { repoId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusId = useId();
  const levelId = useId();

  const statusFilter = searchParams.get("status") ?? "";
  const levelFilter = searchParams.get("level") ?? "";

  const query = useInfiniteQuery({
    queryKey: ["repo-runs", repoId, statusFilter, levelFilter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.getRepositoryRuns(repoId, {
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(levelFilter ? { level: levelFilter } : {}),
        ...(pageParam !== undefined ? { cursor: pageParam } : {}),
        limit: 25,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: repoId.length > 0,
  });

  if (query.error instanceof ApiError && query.error.status === 404) {
    return <NotFoundPage />;
  }

  const updateFilter = (key: "status" | "level", value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value.length > 0) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    setSearchParams(next);
  };

  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];

  const columns: TableColumn<RunListItem>[] = [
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
      key: "queueWait",
      header: COPY.runs.columns.queueWait,
      align: "right",
      render: (r) => formatDurationMs(r.queueWaitMs),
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link
            to={`/repos/${repoId}`}
            className="text-[13px] text-[var(--link)] no-underline hover:underline"
          >
            Back to repository
          </Link>
          <h1 className="mt-1 text-[24px] leading-8 font-semibold text-[var(--text)]">
            {COPY.runs.heading}
          </h1>
        </div>

        <div className="flex flex-wrap gap-3">
          <div>
            <label
              htmlFor={statusId}
              className="block text-[12px] leading-[18px] text-[var(--text-muted)]"
            >
              {COPY.runs.filters.status}
            </label>
            <select
              id={statusId}
              value={statusFilter}
              onChange={(e) => {
                updateFilter("status", e.target.value);
              }}
              className="mt-1 h-9 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[14px] text-[var(--text)]"
            >
              <option value="">{COPY.runs.filters.all}</option>
              <option value="succeeded">{COPY.statusLabels.succeeded}</option>
              <option value="failed">{COPY.statusLabels.failed}</option>
              <option value="skipped">{COPY.statusLabels.skipped}</option>
              <option value="running">{COPY.statusLabels.running}</option>
              <option value="queued">{COPY.statusLabels.queued}</option>
              <option value="superseded">{COPY.statusLabels.superseded}</option>
            </select>
          </div>

          <div>
            <label
              htmlFor={levelId}
              className="block text-[12px] leading-[18px] text-[var(--text-muted)]"
            >
              {COPY.runs.filters.level}
            </label>
            <select
              id={levelId}
              value={levelFilter}
              onChange={(e) => {
                updateFilter("level", e.target.value);
              }}
              className="mt-1 h-9 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[14px] text-[var(--text)]"
            >
              <option value="">{COPY.runs.filters.all}</option>
              <option value="low">{COPY.riskLabels.low}</option>
              <option value="medium">{COPY.riskLabels.medium}</option>
              <option value="high">{COPY.riskLabels.high}</option>
              <option value="critical">{COPY.riskLabels.critical}</option>
            </select>
          </div>
        </div>
      </div>

      {query.isError ? (
        <ErrorState
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isPending ? (
        <div aria-busy="true" aria-label="Loading analyses" className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : null}

      {!query.isPending && !query.isError && rows.length === 0 ? (
        <EmptyState
          title={COPY.runs.emptyTitle}
          body={COPY.runs.emptyBody}
          action={
            statusFilter || levelFilter ? (
              <Button
                variant="secondary"
                compact
                onClick={() => {
                  setSearchParams({});
                }}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {rows.length > 0 ? (
        <div className="space-y-4" aria-live="polite">
          <Table ariaLabel={COPY.runs.heading} columns={columns} rows={rows} rowKey={(r) => r.id} />

          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                loading={query.isFetchingNextPage}
                onClick={() => {
                  void query.fetchNextPage();
                }}
              >
                {COPY.runs.loadMore}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
