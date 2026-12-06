"use client";

import type { CheckIssue, CheckReport } from "@site-saathi/api/modules/maps/checks";
import { PLOT_STATUSES, type PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { cn } from "@site-saathi/ui/lib/utils";
import { CircleAlertIcon, CircleCheckIcon, ScanSearchIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback } from "react";

import { CHECK_MESSAGE_KEYS, UNNUMBERED_CHECK_MESSAGE_KEYS } from "@/i18n/map-keys";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";

import { useEditor } from "./store";

/** An issue in words; stable across renders, so lists built from it can be memoized. */
export function useIssueText() {
  const t = useTranslations("mapEditor");
  const tStatus = useTranslations();
  return useCallback(
    (issue: CheckIssue) => {
      const { detail } = issue;
      const status = String(detail.status ?? "");
      const values = {
        number: String(detail.number ?? ""),
        count: Number(detail.count ?? 0),
        status: (PLOT_STATUSES as readonly string[]).includes(status)
          ? tStatus(STATUS_MESSAGE_KEYS[status as PlotStatus])
          : status,
        numbers: String(detail.numbers ?? ""),
        rest: Number(detail.rest ?? 0),
        size: String(detail.size ?? ""),
        onMap: Number(detail.onMap ?? 0),
        inTable: Number(detail.inTable ?? 0),
        area: Number(detail.area ?? 0),
        measured: Number(detail.measured ?? 0),
        first: String(detail.first ?? ""),
        second: String(detail.second ?? ""),
      };
      if (issue.code === "overlap")
        return values.first && values.second ? t("checks.issues.overlapPlots", values) : t("checks.issues.overlap");
      const unnumbered = UNNUMBERED_CHECK_MESSAGE_KEYS[issue.code as keyof typeof UNNUMBERED_CHECK_MESSAGE_KEYS];
      if (unnumbered && detail.number === undefined) return t(unnumbered, values);
      return t(CHECK_MESSAGE_KEYS[issue.code], values);
    },
    [t, tStatus],
  );
}

function IssueList({ issues, tone }: { issues: CheckIssue[]; tone: "error" | "warning" }) {
  const focusShapes = useEditor((state) => state.focusShapes);
  const text = useIssueText();
  const look =
    tone === "error"
      ? "border-destructive/30 bg-destructive-surface text-destructive-text hover:border-destructive"
      : "border-warning/40 bg-warning-surface text-warning-text hover:border-warning";
  const Icon = tone === "error" ? CircleAlertIcon : TriangleAlertIcon;

  return (
    <ul className="flex flex-col gap-2">
      {issues.map((issue) => (
        <li key={issue.checkId}>
          {issue.shapeIds.length > 0 ? (
            <button
              type="button"
              onClick={() => focusShapes(issue.shapeIds)}
              className={cn(
                "focus-ring flex min-h-hit w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left text-sm",
                look,
              )}
            >
              <ScanSearchIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{text(issue)}</span>
            </button>
          ) : (
            <p className={cn("flex min-h-hit items-start gap-3 rounded-lg border px-3 py-2.5 text-sm", look)}>
              <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{text(issue)}</span>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The Checks tab (AC-11, AC-12): the errors that block publishing, then the warnings that need a reason
 * at publish; choosing one selects and shows its shapes.
 */
export function ChecksPanel({ report }: { report: CheckReport }) {
  const t = useTranslations("mapEditor.checks");

  if (report.errors.length === 0 && report.warnings.length === 0) {
    return (
      <Empty className="border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleCheckIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("noneTitle")}</EmptyTitle>
          <EmptyDescription>{t("noneDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-6 p-5">
      <section className="flex flex-col gap-3">
        <h2
          className={cn(
            "flex items-center gap-2 text-base font-semibold",
            report.errors.length > 0 ? "text-destructive-text" : "text-success-text",
          )}
        >
          {report.errors.length > 0 ? (
            <CircleAlertIcon aria-hidden="true" className="size-5" />
          ) : (
            <CircleCheckIcon aria-hidden="true" className="size-5" />
          )}
          {report.errors.length > 0 ? t("errorsTitle", { count: report.errors.length }) : t("noErrorsTitle")}
        </h2>
        <IssueList issues={report.errors} tone="error" />
      </section>
      {report.warnings.length > 0 ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="flex items-center gap-2 text-base font-semibold text-warning-text">
              <TriangleAlertIcon aria-hidden="true" className="size-5" />
              {t("warningsTitle", { count: report.warnings.length })}
            </h2>
            <p className="text-sm text-muted-foreground">{t("warningsHint")}</p>
          </div>
          <IssueList issues={report.warnings} tone="warning" />
        </section>
      ) : null}
    </div>
  );
}
