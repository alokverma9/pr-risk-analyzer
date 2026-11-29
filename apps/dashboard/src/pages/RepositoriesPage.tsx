import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { RiskBadge } from "../components/Badges.js";
import { EmptyState, ErrorState, Skeleton } from "../components/States.js";
import { type SortDirection, Table, type TableColumn } from "../components/Table.js";
import { api, type RepositoryItem } from "../lib/api.js";
import { COPY, type RiskLevel } from "../lib/copy.js";
import { formatAbsoluteTime, formatInteger, formatRelativeTime, formatUsd } from "../lib/format.js";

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
 * Repositories overview page with client-side filter and sortable table.
 */
export function RepositoriesPage(): ReactNode {
  const filterId = useId();
  const [filterText, setFilterText] = useState("");
  const [sortKey, setSortKey] = useState<string>("lastRunAt");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");

  const query = useQuery({
    queryKey: ["repositories"],
    queryFn: () => api.getRepositories(),
  });

  const handleSort = (key: string): void => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  const filteredRows = useMemo(() => {
    const items = query.data?.items ?? [];
    const term = filterText.trim().toLowerCase();
    const filtered =
      term.length === 0
        ? items
        : items.filter((item) => item.fullName.toLowerCase().includes(term));

    const sorted = [...filtered].sort((a, b) => {
      let cmp: number;
      switch (sortKey) {
        case "fullName":
          cmp = a.fullName.localeCompare(b.fullName);
          break;
        case "runs30d":
          cmp = a.runs30d - b.runs30d;
          break;
        case "avgScore30d":
          cmp = (a.avgScore30d ?? -1) - (b.avgScore30d ?? -1);
          break;
        case "costUsd30d":
          cmp = a.costUsd30d - b.costUsd30d;
          break;
        case "lastRunAt":
        default: {
          const tA = a.lastRunAt !== null ? Date.parse(a.lastRunAt) : 0;
          const tB = b.lastRunAt !== null ? Date.parse(b.lastRunAt) : 0;
          cmp = tA - tB;
          break;
        }
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return sorted;
  }, [query.data, filterText, sortKey, sortDir]);

  const columns: TableColumn<RepositoryItem>[] = [
    {
      key: "fullName",
      header: COPY.repositories.columns.repository,
      sortable: true,
      render: (row) => (
        <Link
          to={`/repos/${row.id}`}
          className="font-medium text-[var(--link)] no-underline hover:underline"
        >
          {row.fullName}
        </Link>
      ),
    },
    {
      key: "visibility",
      header: COPY.repositories.columns.visibility,
      render: (row) => (
        <span className="text-[12px] text-[var(--text-muted)]">
          {row.isPrivate ? "Private" : "Public"}
        </span>
      ),
    },
    {
      key: "runs30d",
      header: COPY.repositories.columns.runs30d,
      align: "right",
      sortable: true,
      render: (row) => formatInteger(row.runs30d),
    },
    {
      key: "avgScore30d",
      header: COPY.repositories.columns.avgRisk,
      sortable: true,
      render: (row) => (
        <RiskBadge level={scoreToRiskLevel(row.avgScore30d)} score={row.avgScore30d} />
      ),
    },
    {
      key: "costUsd30d",
      header: COPY.repositories.columns.cost30d,
      align: "right",
      sortable: true,
      render: (row) => formatUsd(row.costUsd30d),
    },
    {
      key: "lastRunAt",
      header: COPY.repositories.columns.lastRun,
      align: "right",
      sortable: true,
      render: (row) => (
        <span title={formatAbsoluteTime(row.lastRunAt)} className="text-[var(--text-muted)]">
          {formatRelativeTime(row.lastRunAt)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-[24px] leading-8 font-semibold text-[var(--text)]">
          {COPY.repositories.heading}
        </h1>

        <div className="w-full sm:w-64">
          <label
            htmlFor={filterId}
            className="block text-[12px] leading-[18px] text-[var(--text-muted)]"
          >
            {COPY.repositories.filterLabel}
          </label>
          <input
            id={filterId}
            type="search"
            value={filterText}
            onChange={(e) => {
              setFilterText(e.target.value);
            }}
            placeholder={COPY.repositories.filterPlaceholder}
            className="mt-1 h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-3 text-[14px] text-[var(--text)] placeholder:text-[var(--text-muted)]"
          />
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
        <div aria-busy="true" aria-label="Loading repositories" className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : null}

      {query.data !== undefined && query.data.items.length === 0 ? (
        <EmptyState
          title={COPY.repositories.emptyTitle}
          body={COPY.repositories.emptyBody}
          action={
            <a
              href="https://github.com/apps"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center rounded-[var(--radius-md)] bg-[var(--primary)] px-4 text-[14px] font-medium text-[var(--primary-fg)] no-underline hover:bg-[var(--primary-hover)]"
            >
              {COPY.repositories.emptyAction}
            </a>
          }
        />
      ) : null}

      {query.data !== undefined && query.data.items.length > 0 ? (
        <div aria-live="polite">
          <Table
            ariaLabel={COPY.repositories.heading}
            columns={columns}
            rows={filteredRows}
            rowKey={(row) => row.id}
            sortKey={sortKey}
            sortDir={sortDir}
            onSort={handleSort}
          />
        </div>
      ) : null}
    </div>
  );
}
