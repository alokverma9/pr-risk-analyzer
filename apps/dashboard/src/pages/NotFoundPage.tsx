import type { ReactNode } from "react";
import { Link } from "react-router";
import { COPY } from "../lib/copy.js";

/**
 * 404 / inaccessible resource page.
 */
export function NotFoundPage(): ReactNode {
  return (
    <div className="mx-auto max-w-lg rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-6">
      <h1 className="text-[24px] leading-8 font-semibold text-[var(--text)]">
        {COPY.errors.notFoundTitle}
      </h1>
      <p className="mt-2 text-[14px] leading-[22px] text-[var(--text-muted)]">
        {COPY.errors.notFoundBody}
      </p>
      <div className="mt-5">
        <Link
          to="/"
          className="inline-flex h-9 items-center rounded-[var(--radius-md)] bg-[var(--primary)] px-4 text-[14px] font-medium text-[var(--primary-fg)] no-underline hover:bg-[var(--primary-hover)]"
        >
          {COPY.errors.backToRepos}
        </Link>
      </div>
    </div>
  );
}
