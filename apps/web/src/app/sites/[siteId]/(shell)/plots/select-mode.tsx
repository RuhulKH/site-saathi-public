"use client";

import { parsePlotRanges } from "@site-saathi/api/modules/allocations/rules";
import { Button } from "@site-saathi/ui/components/button";
import { FieldError } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { Label } from "@site-saathi/ui/components/label";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useQueries } from "@tanstack/react-query";
import { BookmarkIcon, HandshakeIcon, LassoIcon, ListPlusIcon, UserRoundXIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { useTRPC } from "@/utils/trpc";

import { AllocateDialog, RemoveDialog, type AllocationPick } from "./allocate-dialog";
import {
  closingCountOf,
  MakeAvailableDialog,
  SetAsideDialog,
  type SavedSetAside,
  type SetAsidePlot,
} from "./set-aside-dialog";

/** Plots per details read: a picked set of up to 2000 reads in pages, so no request carries a very long address. */
const DETAILS_PAGE = 100;

function pagesOf<T>(items: readonly T[], size: number): T[][] {
  const pages: T[][] = [];
  for (let start = 0; start < items.length; start += size) pages.push(items.slice(start, start + size));
  return pages;
}

type BarDialog = "set_aside" | "available" | "allocate" | "remove";

/**
 * Select mode's bar (spec 0014, AC-3, AC-4): how many plots are picked, Set aside and Make available for all of
 * them, and Clear. The confirm reads the picked plots' details for how many open requests the save closes; the
 * save's summary names every skipped plot and why, for the screen to show. Spec 0015, AC-1, AC-4: Allocate to broker
 * and Remove from broker too, each with its own confirm and summary.
 */
export function SelectBar({
  siteId,
  picked,
  canSetAside,
  canAllocate,
  onClear,
  onSaved,
}: {
  siteId: string;
  /** The picked plots, in plot order, with their live status. */
  picked: readonly (SetAsidePlot & AllocationPick)[];
  /** `plot.reserve`: Set aside and Make available (spec 0014). */
  canSetAside: boolean;
  /** `plot.assign_broker`: Allocate to broker and Remove from broker (spec 0015). */
  canAllocate: boolean;
  onClear: () => void;
  /** The save's summary in words ("Saved 12. Skipped 14 (Held), 31 (no change)."). */
  onSaved: (summary: string) => void;
}) {
  const t = useTranslations("plots");
  const tAllocations = useTranslations("allocations");
  const tAll = useTranslations();
  const trpc = useTRPC();
  const [dialog, setDialog] = useState<BarDialog | null>(null);
  const [open, setOpen] = useState(false);
  const readsDetails = open && (dialog === "set_aside" || dialog === "available");
  const details = useQueries({
    queries: pagesOf(
      picked.map((plot) => plot.id),
      DETAILS_PAGE,
    ).map((plotIds) => ({ ...trpc.plots.setAsideDetails.queryOptions({ siteId, plotIds }), enabled: readsDetails })),
  });
  const known = details.flatMap((page) => page.data?.plots ?? []);
  const numbers = new Map(picked.map((plot) => [plot.id, plot.number]));

  const summarize = (result: SavedSetAside) => {
    const skipped = result.skipped.map((skip) =>
      t("select.skippedItem", {
        number: skip.number ?? numbers.get(skip.plotId) ?? "",
        why:
          skip.why === "unchanged"
            ? t("select.noChange")
            : skip.why === "not_found" || !skip.status
              ? t("select.removed")
              : tAll(STATUS_MESSAGE_KEYS[skip.status as PlotStatus]),
      }),
    );
    onSaved(
      [
        t("select.saved", { count: result.changed.length }),
        ...(skipped.length > 0 ? [t("select.skipped", { list: skipped.join(", ") })] : []),
      ].join(" "),
    );
  };
  const start = (next: BarDialog) => {
    setDialog(next);
    setOpen(true);
  };

  return (
    <>
      <section
        aria-label={t("select.bar")}
        // Two columns on phones, so the sticky bar leaves the board in view; one wrapping row from 640px.
        className="sticky bottom-20 z-10 mt-4 grid grid-cols-2 items-center gap-3 rounded-xl border bg-card p-3 shadow-card sm:flex sm:flex-wrap md:bottom-4 [&>button]:w-full sm:[&>button]:w-auto"
      >
        <p aria-live="polite" className="text-base font-semibold text-heading tabular-nums sm:mr-auto">
          {t("select.count", { count: picked.length })}
        </p>
        <Button variant="outline" onClick={onClear} disabled={picked.length === 0}>
          <XIcon data-icon="inline-start" aria-hidden="true" />
          {t("select.clear")}
        </Button>
        {canAllocate ? (
          <>
            {/* Short words on phones; the full words stay the name at every width, so it holds the visible text. */}
            <Button
              variant="outline"
              aria-label={tAllocations("select.remove")}
              onClick={() => start("remove")}
              disabled={picked.length === 0}
            >
              <UserRoundXIcon data-icon="inline-start" aria-hidden="true" />
              <span className="sm:hidden">{tAllocations("select.removeShort")}</span>
              <span className="max-sm:hidden">{tAllocations("select.remove")}</span>
            </Button>
            <Button
              variant="outline"
              aria-label={tAllocations("select.allocate")}
              onClick={() => start("allocate")}
              disabled={picked.length === 0}
            >
              <HandshakeIcon data-icon="inline-start" aria-hidden="true" />
              <span className="sm:hidden">{tAllocations("select.allocateShort")}</span>
              <span className="max-sm:hidden">{tAllocations("select.allocate")}</span>
            </Button>
          </>
        ) : null}
        {canSetAside ? (
          <>
            <Button variant="outline" onClick={() => start("available")} disabled={picked.length === 0}>
              {t("select.makeAvailable")}
            </Button>
            <Button onClick={() => start("set_aside")} disabled={picked.length === 0}>
              <BookmarkIcon data-icon="inline-start" aria-hidden="true" />
              {t("select.setAside")}
            </Button>
          </>
        ) : null}
      </section>

      <SetAsideDialog
        siteId={siteId}
        plots={dialog === "set_aside" ? picked : []}
        current={null}
        details={known}
        open={open && dialog === "set_aside"}
        onOpenChange={setOpen}
        onSaved={summarize}
      />
      <MakeAvailableDialog
        siteId={siteId}
        plots={dialog === "available" ? picked : []}
        openRequests={closingCountOf(known, { status: "available" })}
        open={open && dialog === "available"}
        onOpenChange={setOpen}
        onSaved={summarize}
      />
      <AllocateDialog
        siteId={siteId}
        plots={dialog === "allocate" ? picked : []}
        open={open && dialog === "allocate"}
        onOpenChange={setOpen}
        onSaved={onSaved}
      />
      <RemoveDialog
        siteId={siteId}
        plots={dialog === "remove" ? picked : []}
        open={open && dialog === "remove"}
        onOpenChange={setOpen}
        onSaved={onSaved}
      />
    </>
  );
}

/**
 * Select mode's picking tools (spec 0015, AC-5), above the board so the sticky bar stays short on phones: Pick by
 * number with Add, Pick all shown, and on the Map the Lasso toggle. Each adds to the same picks as tapping; past the
 * 2000 plot cap nothing is added. Tapping and Pick by number are the keyboard path for everything the lasso does.
 */
export function PickTools({
  plots,
  shownIds,
  onPick,
  lasso,
}: {
  /** Every live plot of the site, for Pick by number. */
  plots: readonly { id: string; number: string }[];
  /** The plots the current filters show, for Pick all shown. */
  shownIds: readonly string[];
  /** Adds plots to the picks; false when that would pass the 2000 plot cap, and nothing is added. */
  onPick: (plotIds: readonly string[]) => boolean;
  /** On the Map: whether Lasso is on, and its toggle. Null in the List. */
  lasso: { on: boolean; onToggle: () => void } | null;
}) {
  const tAllocations = useTranslations("allocations");
  const id = useId();
  const [entry, setEntry] = useState("");
  const [entryError, setEntryError] = useState<string | null>(null);
  const [pickNote, setPickNote] = useState("");
  /** Pick by number (AC-5): every number known, or nothing added and the unknown ones named. */
  const addByNumber = () => {
    const result = parsePlotRanges(entry, plots);
    if (result.outcome === "empty") return setEntryError(tAllocations("pick.empty"));
    if (result.outcome === "unknown") {
      return setEntryError(
        tAllocations("pick.unknown", { count: result.numbers.length, numbers: result.numbers.join(", ") }),
      );
    }
    if (!onPick(result.plotIds)) return setEntryError(tAllocations("pick.tooMany"));
    setEntry("");
    setEntryError(null);
    setPickNote(tAllocations("pick.added", { count: result.plotIds.length }));
  };
  const pickAllShown = () => {
    if (!onPick(shownIds)) return setEntryError(tAllocations("pick.tooMany"));
    setEntryError(null);
    setPickNote(tAllocations("pick.added", { count: shownIds.length }));
  };

  return (
    <section aria-label={tAllocations("pick.label")} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex w-full min-w-0 flex-col gap-1.5 sm:w-auto sm:max-w-80 sm:flex-1">
          <Label htmlFor={`${id}-numbers`}>{tAllocations("pick.byNumber")}</Label>
          <div className="flex gap-2">
            <Input
              id={`${id}-numbers`}
              className="min-w-0 flex-1"
              value={entry}
              autoComplete="off"
              onChange={(event) => {
                setEntry(event.target.value);
                setEntryError(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addByNumber();
              }}
              aria-invalid={entryError ? true : undefined}
              aria-describedby={entryError ? `${id}-numbers-hint ${id}-numbers-error` : `${id}-numbers-hint`}
            />
            <Button variant="outline" onClick={addByNumber}>
              <ListPlusIcon data-icon="inline-start" aria-hidden="true" />
              {tAllocations("pick.add")}
            </Button>
          </div>
          <p id={`${id}-numbers-hint`} className="text-sm text-muted-foreground">
            {tAllocations("pick.byNumberHint")}
          </p>
          <FieldError id={`${id}-numbers-error`}>{entryError}</FieldError>
        </div>
        <div className="flex flex-wrap gap-3 sm:mt-7">
          <Button variant="outline" onClick={pickAllShown} disabled={shownIds.length === 0}>
            {tAllocations("pick.allShown")}
          </Button>
          {lasso ? (
            // Filled while on, so the mode shows by more than its pressed state.
            <Button
              variant={lasso.on ? "default" : "outline"}
              aria-pressed={lasso.on}
              aria-describedby={`${id}-lasso-hint`}
              onClick={lasso.onToggle}
            >
              <LassoIcon data-icon="inline-start" aria-hidden="true" />
              {tAllocations("pick.lasso")}
              <span id={`${id}-lasso-hint`} hidden>
                {tAllocations("pick.lassoHint")}
              </span>
            </Button>
          ) : null}
        </div>
      </div>
      <p aria-live="polite" className="sr-only">
        {pickNote}
      </p>
    </section>
  );
}
