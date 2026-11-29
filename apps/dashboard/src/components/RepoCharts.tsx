import type { ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ChartFigure } from "../components/ChartFigure.js";
import type { TableColumn } from "../components/Table.js";
import type { LatencyPoint, RiskPoint, UsagePoint } from "../lib/api.js";
import { COPY } from "../lib/copy.js";
import { formatDurationMs, formatInteger, formatScore, formatUsd } from "../lib/format.js";

const TOOLTIP_STYLE = {
  backgroundColor: "var(--surface-raised)",
  border: "1px solid var(--border)",
  borderRadius: "6px",
  color: "var(--text)",
  fontSize: "12px",
};

const AXIS_TICK = { fill: "var(--text-muted)", fontSize: 12 };

export interface RepoChartsProps {
  latencyPoints: LatencyPoint[];
  usagePoints: UsagePoint[];
  riskPoints: RiskPoint[];
  distribution: { low: number; medium: number; high: number; critical: number };
}

interface DistributionRow {
  level: string;
  count: number;
}

/**
 * Lazy-loaded Recharts 2x2 grid for RepositoryDetailPage, each paired with a
 * "View as table" toggle via `ChartFigure`.
 */
export function RepoCharts({
  latencyPoints,
  usagePoints,
  riskPoints,
  distribution,
}: RepoChartsProps): ReactNode {
  const distributionRows: DistributionRow[] = [
    { level: COPY.riskLabels.low, count: distribution.low },
    { level: COPY.riskLabels.medium, count: distribution.medium },
    { level: COPY.riskLabels.high, count: distribution.high },
    { level: COPY.riskLabels.critical, count: distribution.critical },
  ];

  const latencyColumns: TableColumn<LatencyPoint>[] = [
    { key: "ts", header: "Date", render: (r) => r.ts },
    { key: "p50", header: "p50", align: "right", render: (r) => formatDurationMs(r.p50Ms) },
    { key: "p95", header: "p95", align: "right", render: (r) => formatDurationMs(r.p95Ms) },
  ];

  const usageColumns: TableColumn<UsagePoint>[] = [
    { key: "ts", header: "Date", render: (r) => r.ts },
    {
      key: "in",
      header: "Input tokens",
      align: "right",
      render: (r) => formatInteger(r.inputTokens),
    },
    {
      key: "out",
      header: "Output tokens",
      align: "right",
      render: (r) => formatInteger(r.outputTokens),
    },
    { key: "cost", header: "Cost", align: "right", render: (r) => formatUsd(r.costUsd) },
  ];

  const riskColumns: TableColumn<RiskPoint>[] = [
    { key: "ts", header: "Date", render: (r) => r.ts },
    {
      key: "avgScore",
      header: "Average score",
      align: "right",
      render: (r) => formatScore(r.avgScore),
    },
    { key: "runs", header: "Runs", align: "right", render: (r) => formatInteger(r.runs) },
  ];

  const distColumns: TableColumn<DistributionRow>[] = [
    { key: "level", header: "Risk level", render: (r) => r.level },
    { key: "count", header: "Runs", align: "right", render: (r) => formatInteger(r.count) },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <ChartFigure
        title={COPY.repoDetail.charts.latency}
        columns={latencyColumns}
        rows={latencyPoints}
        rowKey={(r) => r.ts}
        renderChart={() => (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={latencyPoints}>
              <CartesianGrid stroke="var(--border)" strokeOpacity={0.5} />
              <XAxis dataKey="ts" tick={AXIS_TICK} />
              <YAxis tick={AXIS_TICK} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Legend />
              <Line
                type="monotone"
                dataKey="p50Ms"
                name="p50 (ms)"
                stroke="var(--chart-1)"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="p95Ms"
                name="p95 (ms)"
                stroke="var(--chart-3)"
                strokeWidth={2}
                strokeDasharray="4 4"
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      />

      <ChartFigure
        title={COPY.repoDetail.charts.usage}
        columns={usageColumns}
        rows={usagePoints}
        rowKey={(r) => r.ts}
        renderChart={() => (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={usagePoints}>
              <CartesianGrid stroke="var(--border)" strokeOpacity={0.5} />
              <XAxis dataKey="ts" tick={AXIS_TICK} />
              <YAxis tick={AXIS_TICK} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Legend />
              <Bar dataKey="inputTokens" name="Input tokens" fill="var(--chart-1)" />
              <Bar dataKey="outputTokens" name="Output tokens" fill="var(--chart-2)" />
            </BarChart>
          </ResponsiveContainer>
        )}
      />

      <ChartFigure
        title={COPY.repoDetail.charts.risk}
        columns={riskColumns}
        rows={riskPoints}
        rowKey={(r) => r.ts}
        renderChart={() => (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={riskPoints}>
              <CartesianGrid stroke="var(--border)" strokeOpacity={0.5} />
              <XAxis dataKey="ts" tick={AXIS_TICK} />
              <YAxis domain={[0, 100]} tick={AXIS_TICK} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Legend />
              <Line
                type="monotone"
                dataKey="avgScore"
                name="Average score"
                stroke="var(--chart-2)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      />

      <ChartFigure
        title={COPY.repoDetail.charts.distribution}
        columns={distColumns}
        rows={distributionRows}
        rowKey={(r) => r.level}
        renderChart={() => (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={distributionRows}>
              <CartesianGrid stroke="var(--border)" strokeOpacity={0.5} />
              <XAxis dataKey="level" tick={AXIS_TICK} />
              <YAxis allowDecimals={false} tick={AXIS_TICK} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Bar dataKey="count" name="Runs" fill="var(--chart-4)" />
            </BarChart>
          </ResponsiveContainer>
        )}
      />
    </div>
  );
}
