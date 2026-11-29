const integerFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const scoreFormatter = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const usdSmallFormatter = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
const usdStandardFormatter = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** Formats an integer count or token count with locale thousands separators. */
export function formatInteger(value: number): string {
  return integerFormatter.format(value);
}

/** Formats a risk score (one decimal place for averages, integer for single run). */
export function formatScore(value: number | null, decimals = 1): string {
  if (value === null) {
    return "—";
  }
  return decimals === 0 ? integerFormatter.format(value) : scoreFormatter.format(value);
}

/** Formats USD to 4 decimals under $1 and 2 decimals otherwise. */
export function formatUsd(value: number): string {
  return Math.abs(value) < 1 && value !== 0
    ? usdSmallFormatter.format(value)
    : usdStandardFormatter.format(value);
}

/** Formats a millisecond duration as `380 ms`, `1.2 s`, or `1 m 5 s`. */
export function formatDurationMs(ms: number | null): string {
  if (ms === null) {
    return "—";
  }
  if (ms < 1000) {
    return `${String(Math.round(ms))} ms`;
  }
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)} s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return `${String(minutes)} m ${String(seconds)} s`;
}

/** Formats an ISO timestamp for absolute display in the user's locale/timezone. */
export function formatAbsoluteTime(iso: string | null): string {
  if (iso === null) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return dateTimeFormatter.format(date);
}

/** Formats a relative time string (e.g. `12 s ago`, `3 h ago`, `2 d ago`). */
export function formatRelativeTime(iso: string | null, nowMs: number = Date.now()): string {
  if (iso === null) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const diffSeconds = Math.max(0, Math.floor((nowMs - date.getTime()) / 1000));
  if (diffSeconds < 60) {
    return `${String(diffSeconds)} s ago`;
  }
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `${String(diffMinutes)} m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${String(diffHours)} h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${String(diffDays)} d ago`;
}
