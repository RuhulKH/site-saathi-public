"use client";

import { formatArea } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { useTRPC } from "@/utils/trpc";

/**
 * The plan's own area table (spec 0009, AC-12), for everyone who sees the map: each row's plot number
 * and area on plan, in the table's order, all of them (at most 2000). The rows load on first open and
 * refetch quietly on `map.published` while the sheet is open, keeping its scroll position. A row whose
 * plot is on the map flies there; one that isn't says so.
 */
export function PlanTableSheet({
  siteId,
  open,
  onOpenChange,
  onMap,
  onPick,
}: {
  siteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whether a printed plot number names a plot with a shape on the published map. */
  onMap: (plotNumber: string) => boolean;
  onPick: (plotNumber: string) => void;
}) {
  const t = useTranslations("plots");
  const tAll = useTranslations();
  const trpc = useTRPC();
  // Loads on the first open; a republish refetches it only while the sheet is open (an idle query just goes stale).
  const table = useQuery({ ...trpc.maps.planTable.queryOptions({ siteId }), enabled: open });
  const areaOf = (sqFt: number) => formatArea(sqFt, tAll("common.units.sqFt"));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent closeLabel={tAll("booking.panel.close")}>
        <SheetHeader>
          <SheetTitle>{t("planTable.title")}</SheetTitle>
          <SheetDescription>{t("planTable.description")}</SheetDescription>
        </SheetHeader>
        <SheetBody className="pb-6">
          {table.isPending ? (
            <div className="flex flex-col gap-2">
              <p role="status" className="sr-only">
                {t("planTable.loading")}
              </p>
              {Array.from({ length: 8 }, (_, index) => (
                <Skeleton key={index} className="h-12 rounded-lg" />
              ))}
            </div>
          ) : table.isError ? (
            <Alert variant="destructive">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription className="flex flex-col items-start gap-3">
                {t("planTable.failed")}
                <Button variant="outline" onClick={() => void table.refetch()}>
                  {t("planTable.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="flex flex-col">
              <div
                aria-hidden="true"
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b px-3 pb-2 text-sm font-semibold text-muted-foreground"
              >
                <span>{t("planTable.plot")}</span>
                <span className="text-right">{t("planTable.area")}</span>
              </div>
              <ul aria-label={t("planTable.title")} className="flex flex-col">
                {table.data.rows.map((row, index) => {
                  const area = row.areaSqft === null ? null : areaOf(row.areaSqft);
                  // The space keeps the visible text ("45 1,200 sq ft") inside the row's name, for
                  // speech input (WCAG 2.5.3); a grid lays out no whitespace, so nothing moves.
                  const cells = (
                    <>
                      <span className="font-semibold text-heading">{row.number}</span>{" "}
                      <span className="text-right tabular-nums">
                        {area ?? <span className="text-muted-foreground">{t("planTable.noArea")}</span>}
                      </span>
                    </>
                  );
                  return (
                    // Printed numbers may repeat on a messy plan, so the row's place is its key.
                    <li key={`${index}:${row.number}`} className="border-b last:border-b-0">
                      {onMap(row.number) ? (
                        <button
                          type="button"
                          onClick={() => onPick(row.number)}
                          aria-label={
                            area === null
                              ? t("planTable.rowNoArea", { number: row.number })
                              : t("planTable.row", { number: row.number, area })
                          }
                          className="focus-ring grid min-h-hit w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md px-3 text-left text-base hover:bg-muted"
                        >
                          {cells}
                        </button>
                      ) : (
                        <div className="grid min-h-hit grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 text-base">
                          <span className="flex flex-col">
                            <span className="font-semibold text-heading">{row.number}</span>
                            <span className="text-sm text-muted-foreground">{t("planTable.notOnMap")}</span>
                          </span>
                          <span className="text-right tabular-nums">
                            {area ?? <span className="text-muted-foreground">{t("planTable.noArea")}</span>}
                          </span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
