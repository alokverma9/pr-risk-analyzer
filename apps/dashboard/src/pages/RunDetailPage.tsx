import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useParams } from "react-router";
import { RiskBadge, StatusBadge } from "../components/Badges.js";
import { Button } from "../components/Button.js";
import { Card } from "../components/Card.js";
import { ErrorState, Skeleton } from "../components/States.js";
import { Table, type TableColumn } from "../components/Table.js";
import { ApiError, api, type RunDetailResponse } from "../lib/api.js";
import { COPY } from "../lib/copy.js";
import { formatDurationMs, formatInteger, formatUsd } from "../lib/format.js";
import { NotFoundPage } from "./NotFoundPage.js";

/**
 * Run detail page showing score breakdown, reasons, impacted modules,
 * stage timings, and LLM usage.
 */
export function RunDetailPage(): ReactNode {
  const { runId = "" } = useParams();
  const [copied, setCopied] = useState(false);

  const query = useQuery({
    queryKey: ["run-detail", runId],
    queryFn: () => api.getRunDetail(runId),
    enabled: runId.length > 0,
  });

  if (query.error instanceof ApiError && query.error.status === 404) {
    return <NotFoundPage />;
  }

  if (query.isError) {
    return (
      <ErrorState
        error={query.error}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }

  if (query.isPending) {
    return (
      <div aria-busy="true" aria-label="Loading analysis details" className="space-y-4">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-32 w-full" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      </div>
    );
  }

  const run = query.data;
  const shortSha = run.headSha.slice(0, 7);

  const handleCopySha = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(run.headSha);
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const impactGroups = new Map<
    string,
    Array<{ impactedFile: string; depth: number; isTest: boolean }>
  >();
  for (const item of run.impact.items) {
    const list = impactGroups.get(item.changedFile) ?? [];
    list.push({ impactedFile: item.impactedFile, depth: item.depth, isTest: item.isTest });
    impactGroups.set(item.changedFile, list);
  }

  const stageEntries = Object.entries(run.timings.stages);
  const totalStageMs = stageEntries.reduce((sum, [, ms]) => sum + ms, 0);

  const usageColumns: TableColumn<RunDetailResponse["usage"][number]>[] = [
    { key: "attempt", header: "Attempt", render: (u) => String(u.attempt) },
    { key: "status", header: "Status", render: (u) => u.status },
    {
      key: "input",
      header: "Input tokens",
      align: "right",
      render: (u) => formatInteger(u.inputTokens),
    },
    {
      key: "output",
      header: "Output tokens",
      align: "right",
      render: (u) => formatInteger(u.outputTokens),
    },
    { key: "cost", header: "Cost", align: "right", render: (u) => formatUsd(u.costUsd) },
    {
      key: "latency",
      header: "Latency",
      align: "right",
      render: (u) => formatDurationMs(u.latencyMs),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[24px] leading-8 font-semibold text-[var(--text)]">
            <a
              href={run.pullRequest.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-[var(--link)] no-underline hover:underline"
            >
              <span>
                #{String(run.pullRequest.number)} {run.pullRequest.title}
              </span>
              <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
            </a>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <StatusBadge status={run.status} />
            {run.assessment !== null ? (
              <RiskBadge level={run.assessment.level} score={run.assessment.score} />
            ) : null}
            <div className="inline-flex items-center gap-1.5 font-mono text-[13px] text-[var(--text-muted)]">
              <span>{shortSha}</span>
              <Button
                variant="ghost"
                compact
                aria-label="Copy commit SHA"
                onClick={() => {
                  void handleCopySha();
                }}
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {run.status === "failed" ? (
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-[var(--risk-critical)] bg-[var(--risk-critical-bg)] p-4"
        >
          <p className="font-semibold text-[var(--text)]">{COPY.runDetail.failedTitle}</p>
          <p className="mt-1 text-[14px] text-[var(--text-muted)]">
            {COPY.errorCodes["internal_error"]}. {COPY.runDetail.failedBodySuffix}
          </p>
        </div>
      ) : null}

      {run.status === "skipped" ? (
        <div
          role="status"
          className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-raised)] p-4"
        >
          <p className="font-semibold text-[var(--text)]">
            {COPY.runDetail.skippedTitles[run.skipReason ?? ""] ?? "Skipped"}
          </p>
        </div>
      ) : null}

      {run.assessment !== null ? (
        <>
          <Card title={COPY.runDetail.sections.summary}>
            <p className="text-[14px] leading-[22px] text-[var(--text)]">
              {run.assessment.summary}
            </p>
            <details className="mt-4 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-raised)] p-3">
              <summary className="cursor-pointer text-[13px] font-medium text-[var(--text)]">
                {COPY.runDetail.disclosure}
              </summary>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-4">
                <div>
                  <dt className="text-[var(--text-muted)]">{COPY.runDetail.fields.model}</dt>
                  <dd className="font-mono text-[var(--text)]">{run.assessment.model}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">
                    {COPY.runDetail.fields.promptVersion}
                  </dt>
                  <dd className="font-mono text-[var(--text)]">{run.assessment.promptVersion}</dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">{COPY.runDetail.fields.confidence}</dt>
                  <dd className="tabular-nums text-[var(--text)]">
                    {Math.round(run.assessment.confidence * 100)}%
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">
                    {COPY.runDetail.fields.inputTruncated}
                  </dt>
                  <dd className="text-[var(--text)]">{run.assessment.truncated ? "Yes" : "No"}</dd>
                </div>
              </dl>
            </details>
          </Card>

          <div>
            <h2 className="mb-3 text-[18px] leading-7 font-semibold text-[var(--text)]">
              {COPY.runDetail.sections.categories}
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {Object.entries(run.assessment.categories).map(([key, cat]) => (
                <Card
                  key={key}
                  headingLevel="h3"
                  title={COPY.categoryLabels[key] ?? key}
                  actions={
                    <span className="font-mono text-[14px] font-semibold tabular-nums text-[var(--text)]">
                      {String(cat.score)}/100
                    </span>
                  }
                >
                  {cat.reasons.length === 0 ? (
                    <p className="text-[13px] text-[var(--text-muted)]">No issues noted.</p>
                  ) : (
                    <ul className="list-disc space-y-1 pl-4 text-[13px] text-[var(--text)]">
                      {cat.reasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                  )}
                </Card>
              ))}
            </div>
          </div>
        </>
      ) : null}

      <Card
        title={COPY.runDetail.sections.impacted}
        {...(run.impact.truncated ? { description: "Showing 200 of many; analysis capped" } : {})}
      >
        {impactGroups.size === 0 ? (
          <p className="text-[13px] text-[var(--text-muted)]">
            No downstream impacted modules detected.
          </p>
        ) : (
          <div className="space-y-3">
            {Array.from(impactGroups.entries()).map(([changedFile, items]) => (
              <div
                key={changedFile}
                className="rounded-[var(--radius-sm)] border border-[var(--border)] p-3"
              >
                <div className="font-mono text-[13px] font-medium text-[var(--text)]">
                  {changedFile}
                </div>
                <ul className="mt-2 space-y-1 pl-4 text-[13px] text-[var(--text-muted)]">
                  {items.map((item, idx) => (
                    <li key={idx} className="font-mono">
                      {item.impactedFile}{" "}
                      <span className="text-[12px]">(depth {String(item.depth)})</span>
                      {item.isTest ? (
                        <span className="ml-2 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
                          test
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={COPY.runDetail.sections.timings}>
        <div className="mb-3 flex flex-wrap gap-6 text-[13px] text-[var(--text-muted)]">
          <span>Queue wait: {formatDurationMs(run.timings.queueWaitMs)}</span>
          <span>Total duration: {formatDurationMs(run.timings.durationMs)}</span>
        </div>
        {stageEntries.length > 0 && totalStageMs > 0 ? (
          <div className="mb-4 flex h-3 w-full overflow-hidden rounded-[var(--radius-sm)] bg-[var(--surface-raised)]">
            {stageEntries.map(([stage, ms], idx) => (
              <div
                key={stage}
                title={`${stage}: ${formatDurationMs(ms)}`}
                style={{
                  width: `${String((ms / totalStageMs) * 100)}%`,
                  backgroundColor: `var(--chart-${String((idx % 5) + 1)})`,
                }}
              />
            ))}
          </div>
        ) : null}
        <dl className="grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-3 md:grid-cols-6">
          {stageEntries.map(([stage, ms]) => (
            <div
              key={stage}
              className="rounded-[var(--radius-sm)] border border-[var(--border)] p-2"
            >
              <dt className="font-mono text-[12px] text-[var(--text-muted)]">{stage}</dt>
              <dd className="mt-0.5 font-mono font-medium tabular-nums text-[var(--text)]">
                {formatDurationMs(ms)}
              </dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card title={COPY.runDetail.sections.usage}>
        {run.usage.length === 0 ? (
          <p className="text-[13px] text-[var(--text-muted)]">No model usage recorded.</p>
        ) : (
          <Table
            ariaLabel={COPY.runDetail.sections.usage}
            columns={usageColumns}
            rows={run.usage}
            rowKey={(u) => String(u.attempt)}
          />
        )}
      </Card>
    </div>
  );
}
