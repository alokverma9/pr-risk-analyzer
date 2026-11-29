import { useState, type ReactNode } from "react";
import { COPY } from "../lib/copy.js";
import { Button } from "./Button.js";
import { Table, type TableColumn } from "./Table.js";

export interface ChartFigureProps<T> {
  title: string;
  description?: string;
  columns: readonly TableColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  renderChart: () => ReactNode;
}

/**
 * Accessible chart container using `<figure>` + `<figcaption>` and a
 * "View as table" / "View as chart" toggle exposing identical data.
 */
export function ChartFigure<T>({
  title,
  description,
  columns,
  rows,
  rowKey,
  renderChart,
}: ChartFigureProps<T>): ReactNode {
  const [viewAsTable, setViewAsTable] = useState(false);

  return (
    <figure className="m-0 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <figcaption>
          <span className="block text-[15px] leading-6 font-semibold text-[var(--text)]">
            {title}
          </span>
          {description !== undefined ? (
            <span className="mt-0.5 block text-[12px] leading-[18px] text-[var(--text-muted)]">
              {description}
            </span>
          ) : null}
        </figcaption>
        <Button
          variant="secondary"
          compact
          aria-pressed={viewAsTable}
          onClick={() => {
            setViewAsTable((prev) => !prev);
          }}
        >
          {viewAsTable ? COPY.repoDetail.viewAsChart : COPY.repoDetail.viewAsTable}
        </Button>
      </div>

      {viewAsTable ? (
        <Table ariaLabel={title} columns={columns} rows={rows} rowKey={rowKey} />
      ) : (
        <div className="h-60 w-full">{renderChart()}</div>
      )}
    </figure>
  );
}
