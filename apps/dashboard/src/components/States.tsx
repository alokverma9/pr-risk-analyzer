import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api.js";
import { COPY } from "../lib/copy.js";
import { Button } from "./Button.js";

/**
 * Layout-matched loading skeleton block.
 */
export function Skeleton({ className = "h-5 w-full" }: { className?: string }): ReactNode {
  return <div className={`pra-skeleton ${className}`} aria-hidden="true" />;
}

/**
 * Icon-free empty state block per UI_UX_GUIDELINES.md §5.
 */
export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}): ReactNode {
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-6 text-left">
      <h2 className="text-[18px] leading-7 font-semibold text-[var(--text)]">{title}</h2>
      <p className="mt-1 max-w-prose text-[14px] leading-[22px] text-[var(--text-muted)]">{body}</p>
      {action !== undefined ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/**
 * Inline alert for API or network errors, showing requestId and retry action.
 */
export function ErrorState({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}): ReactNode {
  const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
  const isRateLimited = error instanceof ApiError && error.status === 429;
  const requestId = error instanceof ApiError ? error.requestId : undefined;

  const message = isOffline
    ? COPY.errors.offline
    : isRateLimited
      ? COPY.errors.rateLimited
      : COPY.errors.generic;

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-md)] border border-[var(--risk-critical)] bg-[var(--risk-critical-bg)] p-4 text-[var(--text)]"
    >
      <div className="flex items-start gap-3">
        <AlertCircle
          className="mt-0.5 h-5 w-5 shrink-0"
          style={{ color: "var(--risk-critical)" }}
          aria-hidden="true"
        />
        <div>
          <p className="text-[14px] font-medium">{message}</p>
          {requestId !== undefined ? (
            <p className="mt-0.5 font-mono text-[12px] text-[var(--text-muted)]">
              {COPY.errors.referencePrefix} {requestId}
            </p>
          ) : null}
        </div>
      </div>
      {onRetry !== undefined ? (
        <Button variant="secondary" compact onClick={onRetry}>
          {COPY.errors.tryAgain}
        </Button>
      ) : null}
    </div>
  );
}
