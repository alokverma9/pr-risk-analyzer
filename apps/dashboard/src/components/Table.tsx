import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";

export type SortDirection = "asc" | "desc";

export interface TableColumn<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  sortable?: boolean;
  mono?: boolean;
  render: (row: T) => ReactNode;
}

export interface TableProps<T> {
  ariaLabel: string;
  columns: readonly TableColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  sortKey?: string;
  sortDir?: SortDirection;
  onSort?: (key: string) => void;
}

/**
 * Accessible data table with sticky header, sortable column buttons (`aria-sort`),
 * and keyboard-focusable horizontal scroll container.
 */
export function Table<T>({
  ariaLabel,
  columns,
  rows,
  rowKey,
  sortKey,
  sortDir,
  onSort,
}: TableProps<T>): ReactNode {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={ariaLabel}
      className="w-full overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)]"
    >
      <table className="w-full border-collapse text-left text-[14px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface)]">
          <tr>
            {columns.map((col) => {
              const isSorted = sortKey === col.key;
              const ariaSort = col.sortable
                ? isSorted
                  ? sortDir === "asc"
                    ? "ascending"
                    : "descending"
                  : "none"
                : undefined;

              return (
                <th
                  key={col.key}
                  scope="col"
                  aria-sort={ariaSort}
                  className={`h-10 px-3 text-[12px] font-medium whitespace-nowrap text-[var(--text-muted)] ${
                    col.align === "right" ? "text-right" : "text-left"
                  }`}
                >
                  {col.sortable && onSort !== undefined ? (
                    <button
                      type="button"
                      onClick={() => {
                        onSort(col.key);
                      }}
                      className={`inline-flex min-h-8 items-center gap-1 rounded-[var(--radius-sm)] px-1 font-medium text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer ${
                        col.align === "right" ? "flex-row-reverse" : ""
                      }`}
                    >
                      <span>{col.header}</span>
                      {isSorted ? (
                        sortDir === "asc" ? (
                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        )
                      ) : (
                        <ArrowUpDown className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    col.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className="h-10 transition-colors duration-150 hover:bg-[var(--surface-raised)]"
            >
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={`px-3 py-2 whitespace-nowrap ${
                    col.align === "right" ? "text-right tabular-nums" : "text-left"
                  } ${col.mono ? "font-mono text-[13px]" : ""}`}
                >
                  {col.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
