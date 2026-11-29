import { useId, useState, type ReactNode } from "react";
import { COPY } from "../lib/copy.js";
import { Button } from "./Button.js";

export type DatePreset = "7" | "30" | "90" | "custom";

export interface DateRangePickerProps {
  from: string;
  to: string;
  preset: DatePreset;
  onChange: (next: { from: string; to: string; preset: DatePreset }) => void;
}

function isoDateDaysAgo(days: number, now: Date = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days));
  return d.toISOString().slice(0, 10);
}

/**
 * Date range selector with 7/30/90 day presets and custom date inputs.
 */
export function DateRangePicker({ from, to, preset, onChange }: DateRangePickerProps): ReactNode {
  const fromId = useId();
  const toId = useId();
  const [showCustom, setShowCustom] = useState(preset === "custom");

  const applyPreset = (days: 7 | 30 | 90): void => {
    setShowCustom(false);
    const today = isoDateDaysAgo(0);
    const start = isoDateDaysAgo(days);
    onChange({ from: start, to: today, preset: String(days) as DatePreset });
  };

  return (
    <div className="flex flex-wrap items-end gap-2">
      <div role="group" aria-label="Date range presets" className="flex flex-wrap gap-1.5">
        <Button
          variant={preset === "7" && !showCustom ? "primary" : "secondary"}
          compact
          onClick={() => {
            applyPreset(7);
          }}
        >
          {COPY.repoDetail.presets["7"]}
        </Button>
        <Button
          variant={preset === "30" && !showCustom ? "primary" : "secondary"}
          compact
          onClick={() => {
            applyPreset(30);
          }}
        >
          {COPY.repoDetail.presets["30"]}
        </Button>
        <Button
          variant={preset === "90" && !showCustom ? "primary" : "secondary"}
          compact
          onClick={() => {
            applyPreset(90);
          }}
        >
          {COPY.repoDetail.presets["90"]}
        </Button>
        <Button
          variant={showCustom || preset === "custom" ? "primary" : "secondary"}
          compact
          onClick={() => {
            setShowCustom(true);
          }}
        >
          {COPY.repoDetail.presets.custom}
        </Button>
      </div>

      {showCustom || preset === "custom" ? (
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label
              htmlFor={fromId}
              className="block text-[12px] leading-[18px] text-[var(--text-muted)]"
            >
              From
            </label>
            <input
              id={fromId}
              type="date"
              value={from}
              max={to}
              onChange={(e) => {
                onChange({ from: e.target.value, to, preset: "custom" });
              }}
              className="h-9 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)]"
            />
          </div>
          <div>
            <label
              htmlFor={toId}
              className="block text-[12px] leading-[18px] text-[var(--text-muted)]"
            >
              To
            </label>
            <input
              id={toId}
              type="date"
              value={to}
              min={from}
              onChange={(e) => {
                onChange({ from, to: e.target.value, preset: "custom" });
              }}
              className="h-9 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)]"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
