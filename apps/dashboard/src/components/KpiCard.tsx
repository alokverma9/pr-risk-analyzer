import type { ReactNode } from "react";

export interface KpiCardProps {
  label: string;
  value: string;
  subLabel?: string;
  screenReaderText: string;
}

/**
 * Metric KPI card with tabular numerals and a screen-reader summary sentence.
 */
export function KpiCard({ label, value, subLabel, screenReaderText }: KpiCardProps): ReactNode {
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="text-[12px] leading-[18px] font-normal text-[var(--text-muted)]">{label}</div>
      <div className="mt-1 text-[28px] leading-[36px] font-semibold tabular-nums text-[var(--text)]">
        {value}
      </div>
      {subLabel !== undefined ? (
        <div className="mt-1 text-[12px] leading-[18px] text-[var(--text-muted)] tabular-nums">
          {subLabel}
        </div>
      ) : null}
      <span className="sr-only">{screenReaderText}</span>
    </div>
  );
}
