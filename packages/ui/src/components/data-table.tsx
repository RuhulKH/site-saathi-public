"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@site-saathi/ui/components/table";
import { cn } from "@site-saathi/ui/lib/utils";
import {
  type ColumnDef,
  type RowData,
  createColumnHelper,
  createSortedRowModel,
  metaHelper,
  rowSortingFeature,
  type SortingState,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import * as React from "react";

export type DataTableColumnMeta = {
  /** Plain label (from messages): the header, the card's meta label, and the sort option. */
  label: string;
  /** Under 768px rows become cards: `title` leads the card, `meta` lines follow, `hidden` drops. */
  mobile: "title" | "meta" | "hidden";
  /** Numbers and money: right aligned, tabular figures. */
  numeric?: boolean;
};

export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    basic: sortFn_basic,
    datetime: sortFn_datetime,
    text: sortFn_text,
  },
  columnMeta: metaHelper<DataTableColumnMeta>(),
});

/** Column helper for `DataTable`: `const helper = dataTableColumns<Booking>()`. */
export function dataTableColumns<TData extends RowData>() {
  return createColumnHelper<typeof dataTableFeatures, TData>();
}

type DataTableProps<TData extends RowData> = {
  // `any` value type: each column from `helper.columns()` keeps its own accessor type.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `unknown` would reject typed columns
  columns: ColumnDef<typeof dataTableFeatures, TData, any>[];
  data: TData[];
  getRowId: (row: TData) => string;
  /** Names the table for assistive tech (visually hidden). */
  caption: string;
  /** Label of the sort select shown above the cards under 768px. */
  sortLabel: string;
  /** Option text in the sort select, for example "Amount, highest first". */
  sortOptionLabel: (columnLabel: string, direction: "asc" | "desc") => string;
  initialSorting?: SortingState;
  status?: "ready" | "loading" | "error";
  /** Shown when there are no rows (an `Empty`). */
  empty: React.ReactNode;
  /** Shown when `status` is `error` (an `Alert`). */
  error?: React.ReactNode;
  className?: string;
};

/**
 * A sortable table from 768px; under 768px each row becomes a card (title, then meta lines) and
 * sorting moves to a select above the cards. The switch is CSS only, so the server render matches.
 * Keep `columns` and `data` stable (module scope or `useMemo`).
 */
function DataTable<TData extends RowData>({
  columns,
  data,
  getRowId,
  caption,
  sortLabel,
  sortOptionLabel,
  initialSorting = [],
  status = "ready",
  empty,
  error,
  className,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = React.useState<SortingState>(initialSorting);
  const table = useTable({
    features: dataTableFeatures,
    columns,
    data,
    getRowId,
    state: { sorting },
    onSortingChange: setSorting,
    enableSortingRemoval: false,
  });

  if (status === "error" && error) {
    return <div className={className}>{error}</div>;
  }

  if (status === "loading") {
    return (
      <div className={cn("flex flex-col gap-2", className)}>
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  const rows = table.getRowModel().rows;
  if (rows.length === 0) {
    return <div className={className}>{empty}</div>;
  }

  const leafColumns = table.getAllLeafColumns();
  const sortable = leafColumns.filter((column) => column.getCanSort());
  const current = sorting[0];
  const sortValue = current ? `${current.id}:${current.desc ? "desc" : "asc"}` : "";

  return (
    <div data-slot="data-table" className={cn("flex flex-col gap-3", className)}>
      {/* Phones: a sort select, then cards. */}
      {sortable.length > 0 ? (
        <div className="flex items-center justify-end gap-3 md:hidden">
          <Select
            value={sortValue}
            onValueChange={(value) => {
              if (typeof value !== "string" || !value) {
                return;
              }
              const [id, direction] = value.split(":");
              setSorting([{ id: id!, desc: direction === "desc" }]);
            }}
          >
            <SelectTrigger aria-label={sortLabel} className="w-full">
              <SelectValue placeholder={sortLabel} />
            </SelectTrigger>
            <SelectContent>
              {sortable.flatMap((column) =>
                (["asc", "desc"] as const).map((direction) => (
                  <SelectItem key={`${column.id}:${direction}`} value={`${column.id}:${direction}`}>
                    {sortOptionLabel(column.columnDef.meta?.label ?? column.id, direction)}
                  </SelectItem>
                )),
              )}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <ul aria-label={caption} className="flex flex-col gap-3 md:hidden">
        {rows.map((row) => {
          const cells = row.getAllCells();
          const titles = cells.filter((cell) => cell.column.columnDef.meta?.mobile === "title");
          const metas = cells.filter((cell) => cell.column.columnDef.meta?.mobile === "meta");
          return (
            <li key={row.id} className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-card">
              {titles.map((cell) => (
                <div key={cell.id} className="text-base font-semibold text-heading">
                  <table.FlexRender cell={cell} />
                </div>
              ))}
              {metas.length > 0 ? (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  {metas.map((cell) => (
                    <React.Fragment key={cell.id}>
                      <dt className="text-muted-foreground">{cell.column.columnDef.meta?.label}</dt>
                      <dd
                        className={cn(
                          "text-right text-foreground",
                          cell.column.columnDef.meta?.numeric && "tabular-nums",
                        )}
                      >
                        <table.FlexRender cell={cell} />
                      </dd>
                    </React.Fragment>
                  ))}
                </dl>
              ) : null}
            </li>
          );
        })}
      </ul>

      {/* Tablet and desktop: the table. */}
      <div className="hidden md:block">
        <Table>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id} className="hover:bg-transparent">
                {group.headers.map((header) => {
                  const meta = header.column.columnDef.meta;
                  const sorted = header.column.getIsSorted();
                  const SortIcon = sorted === "asc" ? ArrowUpIcon : sorted === "desc" ? ArrowDownIcon : ArrowUpDownIcon;
                  return (
                    <TableHead
                      key={header.id}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={cn(meta?.numeric && "text-right")}
                    >
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn(
                            "focus-ring -mx-2 inline-flex h-hit items-center gap-1.5 rounded-md px-2 hover:text-heading",
                            meta?.numeric && "flex-row-reverse",
                            sorted && "text-heading",
                          )}
                        >
                          {meta?.label ?? <table.FlexRender header={header} />}
                          <SortIcon aria-hidden="true" className="size-4" />
                        </button>
                      ) : (
                        (meta?.label ?? <table.FlexRender header={header} />)
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                {row.getAllCells().map((cell) => (
                  <TableCell
                    key={cell.id}
                    className={cn(cell.column.columnDef.meta?.numeric && "text-right tabular-nums")}
                  >
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export { DataTable };
