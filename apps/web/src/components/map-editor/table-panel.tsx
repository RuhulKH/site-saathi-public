"use client";

import { naturalCompare } from "@site-saathi/api/modules/maps/numbering";
import { readRowArea, readRowNumber } from "@site-saathi/api/modules/maps/plan-table";
import { rowStates, type RowState, type RowStatus } from "@site-saathi/api/modules/maps/review";
import { MAX_PLAN_ROWS } from "@site-saathi/api/modules/maps/rules";
import { Button } from "@site-saathi/ui/components/button";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import { dataTableColumns, dataTableFeatures } from "@site-saathi/ui/components/data-table";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { FieldError } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { Switch } from "@site-saathi/ui/components/switch";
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
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClipboardPasteIcon,
  LocateFixedIcon,
  PlusIcon,
  TableIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { ROW_STATUS_MESSAGE_KEYS } from "@/i18n/map-keys";

import { CommitField } from "./commit-field";
import { PasteRowsDialog } from "./paste-rows-dialog";
import { useEditor } from "./store";

type PlanTableRow = { id: string; number: string; areaSqft: number | null; state: RowState };

const helper = dataTableColumns<PlanTableRow>();

/** Rows needing attention sort first when sorting by status. */
const STATUS_ORDER: readonly RowStatus[] = [
  "duplicate",
  "no_plot",
  "no_area",
  "area_differs",
  "not_checked",
  "matched",
];
const STATUS_LOOK: Record<RowStatus, { icon: typeof CircleCheckIcon; tone: string }> = {
  duplicate: { icon: CircleAlertIcon, tone: "text-destructive-text" },
  no_plot: { icon: TriangleAlertIcon, tone: "text-warning-text" },
  no_area: { icon: TriangleAlertIcon, tone: "text-warning-text" },
  area_differs: { icon: TriangleAlertIcon, tone: "text-warning-text" },
  not_checked: { icon: TriangleAlertIcon, tone: "text-muted-foreground" },
  matched: { icon: CircleCheckIcon, tone: "text-primary" },
};

/**
 * The Table tab (spec 0008, AC-14 to AC-16): the plan's area table with each row's status against the plot sharing
 * its number, sortable from the headers. Showing a row selects and centres its plot (or its box on the plan) and
 * outlines its box; choosing a plot anywhere marks its row and scrolls it into view. Numbers and areas are edited
 * in place; rows are added, pasted, and deleted, each one undo step.
 */
export function TablePanel() {
  const t = useTranslations("mapEditor.table");
  const tEditor = useTranslations("mapEditor");
  const id = useId();
  const doc = useEditor((state) => state.doc);
  const readOnly = useEditor((state) => state.readOnly);
  const selectedRowId = useEditor((state) => state.selectedRowId);
  const showTableOnPlan = useEditor((state) => state.showTableOnPlan);
  const setShowTableOnPlan = useEditor((state) => state.setShowTableOnPlan);
  const selectRow = useEditor((state) => state.selectRow);
  const setRow = useEditor((state) => state.setRow);
  const deleteRows = useEditor((state) => state.deleteRows);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [pasteOpen, setPasteOpen] = useState(false);
  const rowElements = useRef(new Map<string, HTMLTableRowElement>());

  const rows = useMemo(() => {
    const states = rowStates(doc);
    return doc.planTable.map((row): PlanTableRow => ({
      id: row.id,
      number: row.number,
      areaSqft: row.areaSqft,
      state: states.get(row.id)!,
    }));
  }, [doc]);
  const present = new Set(rows.map((row) => row.id));
  const picked = [...checked].filter((rowId) => present.has(rowId));

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor((row) => row.number, {
          id: "number",
          header: t("number"),
          sortFn: (a, b, columnId) => naturalCompare(String(a.getValue(columnId)), String(b.getValue(columnId))),
          meta: { label: t("number"), mobile: "title" },
        }),
        helper.accessor((row) => row.areaSqft ?? undefined, {
          id: "area",
          header: t("area"),
          sortFn: "basic",
          sortUndefined: "last",
          meta: { label: t("area"), mobile: "meta" },
        }),
        helper.accessor((row) => STATUS_ORDER.indexOf(row.state.status) * 1000 + (row.state.percent ?? 0), {
          id: "status",
          header: t("status"),
          sortFn: "basic",
          meta: { label: t("status"), mobile: "meta" },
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
    enableSortingRemoval: true,
  });

  // A row chosen from the plan or another tab comes into view here (AC-14).
  useEffect(() => {
    if (selectedRowId) rowElements.current.get(selectedRowId)?.scrollIntoView({ block: "nearest" });
  }, [selectedRowId]);

  const allChecked = rows.length > 0 && picked.length === rows.length;
  const statusText = (state: RowState) =>
    state.status === "area_differs"
      ? tEditor(ROW_STATUS_MESSAGE_KEYS.area_differs, { percent: state.percent ?? 0 })
      : tEditor(ROW_STATUS_MESSAGE_KEYS[state.status]);

  return (
    <div className="flex flex-col gap-5 p-3">
      <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3 px-2 pt-2">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id={`${id}-title`} className="text-base font-semibold text-heading">
            {t("title")}
          </h2>
          <span className="text-sm text-muted-foreground tabular-nums">{t("rowsCount", { count: rows.length })}</span>
        </div>
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
        <label className="flex min-h-hit items-center gap-3 text-sm font-medium text-heading">
          <Switch
            checked={showTableOnPlan}
            onCheckedChange={(on) => setShowTableOnPlan(on)}
            aria-describedby={`${id}-toggle-hint`}
          />
          {t("showOnPlan")}
        </label>
        <p id={`${id}-toggle-hint`} className="-mt-2 text-sm text-muted-foreground">
          {t("showOnPlanHint")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={readOnly || rows.length >= MAX_PLAN_ROWS}
            onClick={() => setPasteOpen(true)}
          >
            <ClipboardPasteIcon aria-hidden="true" />
            {t("paste")}
          </Button>
          {rows.length > 0 ? (
            <Button
              variant="outline"
              disabled={readOnly || picked.length === 0}
              onClick={() => {
                deleteRows(picked);
                setChecked(new Set());
              }}
            >
              <Trash2Icon aria-hidden="true" />
              {t("deleteSelected", { count: picked.length })}
            </Button>
          ) : null}
        </div>
      </section>

      {rows.length === 0 ? (
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TableIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("emptyDescription")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Table className="text-sm">
          <TableCaption className="sr-only">{t("caption")}</TableCaption>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id} className="hover:bg-transparent">
                <TableHead className="w-10 px-2">
                  <Checkbox
                    aria-label={t("selectAll")}
                    checked={allChecked}
                    indeterminate={picked.length > 0 && !allChecked}
                    disabled={readOnly}
                    onCheckedChange={(on) => setChecked(on ? new Set(rows.map((row) => row.id)) : new Set())}
                  />
                </TableHead>
                {group.headers.map((header) => {
                  const meta = header.column.columnDef.meta;
                  const sorted = header.column.getIsSorted();
                  const SortIcon = sorted === "asc" ? ArrowUpIcon : sorted === "desc" ? ArrowDownIcon : ArrowUpDownIcon;
                  return (
                    <TableHead
                      key={header.id}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className="px-2"
                    >
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className={cn(
                          "focus-ring -mx-1 inline-flex h-hit items-center gap-1 rounded-md px-1 whitespace-nowrap hover:text-heading",
                          sorted && "text-heading",
                        )}
                      >
                        {meta?.label}
                        <SortIcon aria-hidden="true" className="size-3.5" />
                      </button>
                    </TableHead>
                  );
                })}
                <TableHead className="w-12 px-1">
                  <span className="sr-only">{t("showColumn")}</span>
                </TableHead>
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((tableRow) => {
              const row = tableRow.original;
              const isChosen = row.id === selectedRowId;
              const look = STATUS_LOOK[row.state.status];
              return (
                <TableRow
                  key={row.id}
                  ref={(element) => {
                    if (element) rowElements.current.set(row.id, element);
                    else rowElements.current.delete(row.id);
                  }}
                  data-state={isChosen ? "selected" : undefined}
                  className="align-top data-[state=selected]:bg-accent"
                >
                  <TableCell className="px-2 pt-3.5">
                    <Checkbox
                      aria-label={t("selectRow", { number: row.number })}
                      checked={checked.has(row.id)}
                      disabled={readOnly}
                      onCheckedChange={(on) =>
                        setChecked((current) => {
                          const next = new Set(current);
                          if (on) next.add(row.id);
                          else next.delete(row.id);
                          return next;
                        })
                      }
                    />
                  </TableCell>
                  <TableCell className="px-1">
                    <CommitField
                      label={t("numberCell", { number: row.number })}
                      hideLabel
                      value={row.number}
                      disabled={readOnly}
                      className="w-20"
                      commit={(text) => {
                        const number = readRowNumber(text);
                        if (number === null) return t("numberInvalid");
                        setRow(row.id, { number });
                        return null;
                      }}
                    />
                  </TableCell>
                  <TableCell className="px-1">
                    <CommitField
                      label={t("areaCell", { number: row.number })}
                      hideLabel
                      value={row.areaSqft === null ? "" : String(row.areaSqft)}
                      disabled={readOnly}
                      inputMode="decimal"
                      className="w-24"
                      commit={(text) => {
                        const areaSqft = readRowArea(text);
                        if (areaSqft === "invalid") return t("areaInvalid");
                        setRow(row.id, { areaSqft });
                        return null;
                      }}
                    />
                  </TableCell>
                  <TableCell className={cn("px-2 pt-3.5 whitespace-normal", look.tone)}>
                    <span className="inline-flex items-start gap-1.5">
                      <look.icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      {statusText(row.state)}
                    </span>
                  </TableCell>
                  <TableCell className="px-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("show", { number: row.number })}
                      aria-pressed={isChosen}
                      onClick={() => selectRow(row.id)}
                    >
                      <LocateFixedIcon aria-hidden="true" />
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <AddRowForm full={rows.length >= MAX_PLAN_ROWS} />
      {pasteOpen ? <PasteRowsDialog existingRows={rows.length} onClose={() => setPasteOpen(false)} /> : null}
    </div>
  );
}

/** Adds one typed row (AC-16): a number passing the stored rule, and an area or none. */
function AddRowForm({ full }: { full: boolean }) {
  const t = useTranslations("mapEditor.table");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const addRow = useEditor((state) => state.addRow);
  const [draft, setDraft] = useState({ number: "", area: "" });
  const [error, setError] = useState<string | null>(null);
  const disabled = readOnly || full;

  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2 border-t px-2 pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        const number = readRowNumber(draft.number);
        const areaSqft = readRowArea(draft.area);
        if (number === null) return setError(t("numberInvalid"));
        if (areaSqft === "invalid") return setError(t("areaInvalid"));
        addRow({ number, areaSqft });
        setDraft({ number: "", area: "" });
        setError(null);
      }}
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold text-heading">
        {t("addTitle")}
      </h3>
      <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
        {(
          [
            ["number", t("number"), "text"],
            ["area", t("area"), "decimal"],
          ] as const
        ).map(([key, label, inputMode]) => (
          <div key={key} className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-${key}`} className="text-sm font-medium text-heading">
              {label}
            </label>
            <Input
              id={`${id}-${key}`}
              value={draft[key]}
              inputMode={inputMode}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : full ? `${id}-full` : undefined}
            />
          </div>
        ))}
        <Button type="submit" variant="outline" size="icon" aria-label={t("add")} disabled={disabled}>
          <PlusIcon aria-hidden="true" />
        </Button>
      </div>
      <FieldError id={`${id}-error`}>{error}</FieldError>
      {full ? (
        <p id={`${id}-full`} className="text-sm text-muted-foreground">
          {t("full")}
        </p>
      ) : null}
    </form>
  );
}
