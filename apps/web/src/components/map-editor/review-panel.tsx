"use client";

import type { ReviewGroups, ReviewItem, ReviewReason } from "@site-saathi/api/modules/maps/review";
import type { DetectionReport } from "@site-saathi/api/modules/plans/detection";
import { Button } from "@site-saathi/ui/components/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { cn } from "@site-saathi/ui/lib/utils";
import { CheckCheckIcon, ChevronLeftIcon, ChevronRightIcon, CircleCheckIcon, CircleHelpIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { REVIEW_REASON_MESSAGE_KEYS } from "@/i18n/map-keys";

import type { AcceptTarget } from "./accept-dialog";
import { FoundScale } from "./found-scale";
import { useEditor } from "./store";

/**
 * The Needs a look item after (`1`) or before (`-1`) the one selected, wrapping at the ends; the first or last when
 * none is selected (spec 0008, AC-12: Previous and Next, also on `[` and `]`). Null when nothing needs a look.
 */
export function stepReview(
  items: readonly ReviewItem[],
  selection: readonly string[],
  direction: 1 | -1,
): string | null {
  if (items.length === 0) return null;
  const at = selection.length === 1 ? items.findIndex((item) => item.shapeId === selection[0]) : -1;
  if (at === -1) return items[direction === 1 ? 0 : items.length - 1]!.shapeId;
  return items[(at + direction + items.length) % items.length]!.shapeId;
}

/** How many shapes still need review, the Review tab's count. */
export const reviewCount = (review: ReviewGroups) =>
  review.matched.length + review.needsLook.length + review.areas.length;

/**
 * The Review tab (spec 0008, AC-11 and AC-12): the scale found on the plan, then Matched (accepted together, once
 * the scale is confirmed), Needs a look (each with its reasons, stepped through with Previous and Next), and Roads
 * and open areas. Choosing an item selects and centres its shape. Groups follow every change within a second.
 */
export function ReviewPanel({
  review,
  detection,
  hasTable,
  onAccept,
}: {
  review: ReviewGroups;
  detection: DetectionReport | null;
  hasTable: boolean;
  onAccept: (target: AcceptTarget) => void;
}) {
  const t = useTranslations("mapEditor.review");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const selection = useEditor((state) => state.selection);
  const focusShapes = useEditor((state) => state.focusShapes);
  const reasonText = useReasonText();

  if (reviewCount(review) === 0 && !review.scaleNeedsConfirm) {
    return (
      <Empty className="border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCheckIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("doneTitle")}</EmptyTitle>
          <EmptyDescription>{t("doneDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const selected = selection.length === 1 ? selection[0] : undefined;
  const position = review.needsLook.findIndex((item) => item.shapeId === selected);
  const step = (direction: 1 | -1) => {
    const next = stepReview(review.needsLook, selection, direction);
    if (next) focusShapes([next]);
  };

  return (
    <div className="flex flex-col gap-8 p-5">
      <p className="text-sm text-muted-foreground">{t("intro")}</p>

      {review.scaleNeedsConfirm ? (
        <section aria-labelledby={`${id}-scale`} className="flex flex-col gap-2">
          <h2 id={`${id}-scale`} className="text-base font-semibold text-heading">
            {t("scaleTitle")}
          </h2>
          <FoundScale detection={detection} />
        </section>
      ) : null}

      <section aria-labelledby={`${id}-matched`} className="flex flex-col gap-3">
        <GroupHeader
          id={`${id}-matched`}
          title={t("matchedTitle")}
          count={t("plotsCount", { count: review.matched.length })}
          icon="matched"
        />
        <p className="text-sm text-muted-foreground">{hasTable ? t("matchedHintTable") : t("matchedHintSizes")}</p>
        {review.matched.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <Button
              className="self-start"
              disabled={readOnly || review.scaleNeedsConfirm}
              aria-describedby={review.scaleNeedsConfirm ? `${id}-scale-first` : undefined}
              onClick={() => onAccept({ kind: "plots", ids: review.matched })}
            >
              <CheckCheckIcon aria-hidden="true" />
              {t("acceptMatched")}
            </Button>
            {review.scaleNeedsConfirm ? (
              <p id={`${id}-scale-first`} className="text-sm text-warning-text">
                {t("confirmScaleFirst")}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-heading">{t("noneMatched")}</p>
        )}
      </section>

      <section aria-labelledby={`${id}-look`} className="flex flex-col gap-3">
        <GroupHeader
          id={`${id}-look`}
          title={t("lookTitle")}
          count={t("plotsCount", { count: review.needsLook.length })}
          icon="look"
        />
        {review.needsLook.length > 0 ? (
          <>
            <p className="text-sm text-muted-foreground">{t("lookHint")}</p>
            <div className="flex items-center gap-2">
              <Button variant="outline" aria-keyshortcuts="[" onClick={() => step(-1)}>
                <ChevronLeftIcon aria-hidden="true" />
                {t("previous")}
              </Button>
              <Button variant="outline" aria-keyshortcuts="]" onClick={() => step(1)}>
                {t("next")}
                <ChevronRightIcon aria-hidden="true" />
              </Button>
              {position >= 0 ? (
                <p role="status" className="ml-auto text-sm text-muted-foreground tabular-nums">
                  {t("position", { index: position + 1, count: review.needsLook.length })}
                </p>
              ) : null}
            </div>
            <ul className="flex flex-col gap-1">
              {review.needsLook.map((item) => {
                const isSelected = item.shapeId === selected;
                return (
                  <li key={item.shapeId}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => focusShapes([item.shapeId])}
                      className={cn(
                        "focus-ring flex min-h-hit w-full flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left hover:border-primary",
                        isSelected ? "border-primary bg-accent" : "border-border bg-card",
                      )}
                    >
                      <span className="text-sm font-semibold text-heading">
                        {item.number ? t("plot", { number: item.number }) : t("noNumber")}
                      </span>
                      <span className="text-sm text-warning-text">{item.reasons.map(reasonText).join(" · ")}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="text-sm text-heading">{t("noneLook")}</p>
        )}
      </section>

      {review.areas.length > 0 ? (
        <section aria-labelledby={`${id}-areas`} className="flex flex-col gap-3">
          <GroupHeader
            id={`${id}-areas`}
            title={t("areasTitle")}
            count={t("shapesCount", { count: review.areas.length })}
          />
          <p className="text-sm text-muted-foreground">{t("areasHint")}</p>
          <Button
            variant="outline"
            className="self-start"
            disabled={readOnly}
            onClick={() => onAccept({ kind: "areas", ids: review.areas })}
          >
            <CheckCheckIcon aria-hidden="true" />
            {t("acceptAreas")}
          </Button>
        </section>
      ) : null}
    </div>
  );
}

/** A group's heading with its count; the icon repeats the badge each group shows on the plan (AC-13). */
function GroupHeader({
  id,
  title,
  count,
  icon,
}: {
  id: string;
  title: string;
  count: string;
  icon?: "matched" | "look";
}) {
  const Icon = icon === "matched" ? CircleCheckIcon : icon === "look" ? CircleHelpIcon : null;
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 id={id} className="flex items-center gap-2 text-base font-semibold text-heading">
        {Icon ? (
          <Icon
            aria-hidden="true"
            className={cn("size-5 self-center", icon === "matched" ? "text-primary" : "text-warning-text")}
          />
        ) : null}
        {title}
      </h2>
      <span className="text-sm text-muted-foreground tabular-nums">{count}</span>
    </div>
  );
}

/** A review reason in words. */
function useReasonText() {
  const t = useTranslations("mapEditor");
  return (reason: ReviewReason) => {
    switch (reason.code) {
      case "several_numbers":
        return t(REVIEW_REASON_MESSAGE_KEYS.several_numbers, { numbers: reason.numbers.join(", ") });
      case "area_differs":
        return t(REVIEW_REASON_MESSAGE_KEYS.area_differs, { percent: reason.percent });
      default:
        return t(REVIEW_REASON_MESSAGE_KEYS[reason.code]);
    }
  };
}
