import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle,
  Clock,
  Layers,
  Loader,
  OctagonAlert,
  SkipForward,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";
import { COPY, type RiskLevel, type RunStatus } from "../lib/copy.js";

const RISK_STYLES: Record<RiskLevel, { color: string; bg: string }> = {
  low: { color: "var(--risk-low)", bg: "var(--risk-low-bg)" },
  medium: { color: "var(--risk-medium)", bg: "var(--risk-medium-bg)" },
  high: { color: "var(--risk-high)", bg: "var(--risk-high-bg)" },
  critical: { color: "var(--risk-critical)", bg: "var(--risk-critical-bg)" },
};

function renderRiskIcon(level: RiskLevel): ReactNode {
  const props = { className: "h-4 w-4 shrink-0", strokeWidth: 1.5, "aria-hidden": true as const };
  switch (level) {
    case "low":
      return <CheckCircle {...props} />;
    case "medium":
      return <AlertCircle {...props} />;
    case "high":
      return <AlertTriangle {...props} />;
    case "critical":
      return <OctagonAlert {...props} />;
  }
}

/**
 * Risk level badge pairing tinted background, semantic color, icon, and text.
 */
export function RiskBadge({
  level,
  score,
}: {
  level: RiskLevel | null;
  score?: number | null;
}): ReactNode {
  if (level === null) {
    return <span className="text-[12px] text-[var(--text-muted)]">—</span>;
  }

  const style = RISK_STYLES[level];
  const label = COPY.riskLabels[level];
  const text =
    score !== undefined && score !== null ? `${label} · ${String(Math.round(score))}` : label;

  return (
    <span
      className="inline-flex h-6 items-center gap-1.5 rounded-[var(--radius-sm)] px-2 text-[12px] font-medium tabular-nums"
      style={{ color: style.color, backgroundColor: style.bg }}
    >
      {renderRiskIcon(level)}
      <span>{text}</span>
    </span>
  );
}

function renderStatusIcon(status: RunStatus): ReactNode {
  const props = { className: "h-4 w-4 shrink-0", strokeWidth: 1.5, "aria-hidden": true as const };
  switch (status) {
    case "succeeded":
      return <Check {...props} style={{ color: "var(--risk-low)" }} />;
    case "running":
      return (
        <Loader
          className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none"
          strokeWidth={1.5}
          aria-hidden="true"
          style={{ color: "var(--link)" }}
        />
      );
    case "queued":
      return <Clock {...props} style={{ color: "var(--text-muted)" }} />;
    case "failed":
      return <XCircle {...props} style={{ color: "var(--risk-critical)" }} />;
    case "skipped":
      return <SkipForward {...props} style={{ color: "var(--text-muted)" }} />;
    case "superseded":
      return <Layers {...props} style={{ color: "var(--text-muted)" }} />;
  }
}

/**
 * Run status badge with icon and neutral background.
 */
export function StatusBadge({ status }: { status: RunStatus }): ReactNode {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-raised)] px-2 text-[12px] font-medium text-[var(--text)]">
      {renderStatusIcon(status)}
      <span>{COPY.statusLabels[status]}</span>
    </span>
  );
}
