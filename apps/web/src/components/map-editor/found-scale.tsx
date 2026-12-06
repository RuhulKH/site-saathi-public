"use client";

import { formatFeet } from "@site-saathi/api/modules/maps/lengths";
import type { DetectionReport } from "@site-saathi/api/modules/plans/detection";
import { Button } from "@site-saathi/ui/components/button";
import { CheckIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { useEditor } from "./store";

/** A length for a message: `40` reads as "40 ft", while `39'7"` already carries its marks (`marked`). */
export function printedLength(feet: number): { length: string; marked: "true" | "false" } {
  const length = formatFeet(feet);
  return { length, marked: length.includes("'") ? "true" : "false" };
}

/**
 * The scale found on the plan, waiting for the admin (spec 0008, AC-5): how many printed sizes agree, and Confirm
 * scale, as one undo step. Shown in the Plan tab and the Review tab while the scale needs confirming; nothing else.
 */
export function FoundScale({ detection }: { detection: Pick<DetectionReport, "scale"> | null }) {
  const t = useTranslations("mapEditor.plan");
  const readOnly = useEditor((state) => state.readOnly);
  const scaleLine = useEditor((state) => state.doc.scaleLine);
  const confirmScale = useEditor((state) => state.confirmScale);
  if (!scaleLine?.needsReview) return null;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning-surface p-3 text-warning-text">
      <p className="flex items-start gap-2 text-sm font-medium">
        <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {detection?.scale ? t("scaleFound", detection.scale) : t("scaleFoundUncounted")}
      </p>
      <p className="text-sm">{t("scaleFoundHint", printedLength(scaleLine.lengthFt))}</p>
      <Button variant="outline" className="self-start" disabled={readOnly} onClick={confirmScale}>
        <CheckIcon aria-hidden="true" />
        {t("confirmScale")}
      </Button>
    </div>
  );
}
