import type { ReactNode } from "react";

export interface CardProps {
  title?: string;
  headingLevel?: "h2" | "h3";
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Surface container with 1px border and optional header.
 */
export function Card({
  title,
  headingLevel = "h2",
  description,
  actions,
  children,
  className = "",
}: CardProps): ReactNode {
  const Heading = headingLevel;
  return (
    <section
      className={`rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 ${className}`}
    >
      {title !== undefined || actions !== undefined ? (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title !== undefined ? (
              <Heading className="text-[15px] leading-6 font-semibold text-[var(--text)]">
                {title}
              </Heading>
            ) : null}
            {description !== undefined ? (
              <p className="mt-0.5 text-[12px] leading-[18px] text-[var(--text-muted)]">
                {description}
              </p>
            ) : null}
          </div>
          {actions !== undefined ? <div className="shrink-0">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
