"use client";

import type { CheckReport } from "@site-saathi/api/modules/maps/checks";
import { FACINGS, isPlotShape, type Facing } from "@site-saathi/api/modules/maps/doc";
import { plotArea } from "@site-saathi/api/modules/maps/geometry";
import { formatFeet } from "@site-saathi/api/modules/maps/lengths";
import { naturalCompare } from "@site-saathi/api/modules/maps/numbering";
import { dataTableColumns, dataTableFeatures } from "@site-saathi/ui/components/data-table";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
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
import { type SortingState, useTable } from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, SquareDashedIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { FACING_MESSAGE_KEYS } from "@/i18n/booking-keys";

import { useIssueText } from "./checks-panel";
import { useEditor } from "./store";

type PlotRow = {
  id: string;
  number: string | null;
  widthFt: number | null;
  depthFt: number | null;
  area: number | null;
  facing: Facing | null;
  flags: ("corner" | "mainRoad" | "gardenFacing")[];
  issues: string[];
};

const helper = dataTableColumns<PlotRow>();

/** Empty values sort after every value, whichever way the column is sorted. */
const SORT_EMPTY_LAST = "last" as const;

/**
 * The Plots tab (AC-8): every plot shape with its number, size, area, and facing, sortable from the
 * headers, with its flags and issues under the number. Choosing a plot selects it and centres it; Shift
 * adds it to the selection.
 */
export function PlotsPanel({ report }: { report: CheckReport }) {
  const t = useTranslations("mapEditor.plots");
  const tBooking = useTranslations("booking");
  const format = useFormatter();
  const shapes = useEditor((state) => state.doc.shapes);
  const selection = useEditor((state) => state.selection);
  const focusShapes = useEditor((state) => state.focusShapes);
  const select = useEditor((state) => state.select);
  const issueText = useIssueText();
  const [sorting, setSorting] = useState<SortingState>([{ id: "number", desc: false }]);

  const rows = useMemo(() => {
    const issues = new Map<string, string[]>();
    for (const issue of [...report.errors, ...report.warnings]) {
      for (const shapeId of issue.shapeIds) issues.set(shapeId, [...(issues.get(shapeId) ?? []), issueText(issue)]);
    }
    return shapes.filter(isPlotShape).map((shape): PlotRow => ({
      id: shape.id,
      number: shape.plot.number,
      widthFt: shape.plot.widthFt,
      depthFt: shape.plot.depthFt,
      area: plotArea(shape.plot),
      facing: shape.plot.facing,
      flags: [
        ...(shape.plot.isCorner ? (["corner"] as const) : []),
        ...(shape.plot.mainRoad ? (["mainRoad"] as const) : []),
        ...(shape.plot.gardenFacing ? (["gardenFacing"] as const) : []),
      ],
      issues: issues.get(shape.id) ?? [],
    }));
  }, [shapes, report, issueText]);

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor((row) => row.number ?? undefined, {
          id: "number",
          header: t("number"),
          sortFn: (a, b, columnId) => naturalCompare(String(a.getValue(columnId)), String(b.getValue(columnId))),
          sortUndefined: SORT_EMPTY_LAST,
          meta: { label: t("number"), mobile: "title" },
        }),
        helper.accessor(
          (row) => (row.widthFt !== null && row.depthFt !== null ? row.widthFt * 100_000 + row.depthFt : undefined),
          {
            id: "size",
            header: t("size"),
            sortFn: "basic",
            sortUndefined: SORT_EMPTY_LAST,
            meta: { label: t("size"), mobile: "meta" },
          },
        ),
        helper.accessor((row) => row.area ?? undefined, {
          id: "area",
          header: t("area"),
          sortFn: "basic",
          sortUndefined: SORT_EMPTY_LAST,
          meta: { label: t("area"), mobile: "meta", numeric: true },
        }),
        helper.accessor((row) => (row.facing === null ? undefined : FACINGS.indexOf(row.facing)), {
          id: "facing",
          header: t("facing"),
          sortFn: "basic",
          sortUndefined: SORT_EMPTY_LAST,
          meta: { label: t("facing"), mobile: "meta" },
        }),
      ]),
    [t],
  );

  const table = useTable({
    features: dataTableFeatures,
    columns,
    data: rows,
    getRowId: (row) => row.id,
    state: { sorting },
    onSortingChange: setSorting,
    enableSortingRemoval: false,
  });

  if (rows.length === 0) {
    return (
      <Empty className="border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SquareDashedIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("emptyDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const selected = new Set(selection);
  const flagText = { corner: t("corner"), mainRoad: t("mainRoad"), gardenFacing: t("gardenFacing") };

  return (
    <div className="p-3">
      <Table className="text-sm">
        <TableCaption className="sr-only">{t("caption")}</TableCaption>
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
                    className={cn("px-2 whitespace-normal", meta?.numeric && "text-right")}
                  >
                    <button
                      type="button"
                      onClick={header.column.getToggleSortingHandler()}
                      className={cn(
                        "focus-ring -mx-1 inline-flex h-hit items-center gap-1 rounded-md px-1 hover:text-heading",
                        meta?.numeric && "flex-row-reverse",
                        sorted && "text-heading",
                      )}
                    >
                      {meta?.label}
                      <SortIcon aria-hidden="true" className="size-3.5" />
                    </button>
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => {
            const plot = row.original;
            const isSelected = selected.has(plot.id);
            const flagLine = plot.flags.map((flag) => flagText[flag]).join(" · ");
            return (
              <TableRow
                key={row.id}
                data-state={isSelected ? "selected" : undefined}
                className="align-top data-[state=selected]:bg-accent"
              >
                <TableCell className="px-2 whitespace-normal">
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={plot.number ? t("selectPlot", { number: plot.number }) : t("selectUnnumbered")}
                    onClick={(event) => (event.shiftKey ? select([plot.id], "toggle") : focusShapes([plot.id]))}
                    className="focus-ring -mx-1 inline-flex min-h-hit items-center rounded-md px-1 font-semibold text-heading hover:underline"
                  >
                    {plot.number ?? <span className="font-normal text-muted-foreground italic">{t("noNumber")}</span>}
                  </button>
                  {flagLine ? <p className="text-xs text-muted-foreground">{flagLine}</p> : null}
                  {plot.issues.map((text) => (
                    <p key={text} className="text-xs text-destructive-text">
                      {text}
                    </p>
                  ))}
                </TableCell>
                <TableCell className="px-2 whitespace-normal tabular-nums">
                  {plot.widthFt !== null && plot.depthFt !== null
                    ? t("sizeValue", { width: formatFeet(plot.widthFt), depth: formatFeet(plot.depthFt) })
                    : t("notSet")}
                </TableCell>
                <TableCell className="px-2 text-right whitespace-normal tabular-nums">
                  {plot.area === null ? t("notSet") : format.number(plot.area, { maximumFractionDigits: 2 })}
                </TableCell>
                <TableCell className="px-2 whitespace-normal">
                  {plot.facing ? tBooking(FACING_MESSAGE_KEYS[plot.facing]) : t("notSet")}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
