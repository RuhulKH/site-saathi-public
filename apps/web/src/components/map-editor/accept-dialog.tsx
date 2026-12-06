"use client";

import { Button } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { useTranslations } from "next-intl";
import { useState } from "react";

export type AcceptTarget = { kind: "plots" | "areas"; ids: readonly string[] };

/**
 * Confirms a bulk accept from the Review tab (spec 0008, AC-12): "Mark N plots as reviewed?". Confirming marks them
 * all as one undo step.
 */
export function AcceptDialog({
  target,
  onClose,
  onConfirm,
}: {
  target: AcceptTarget | null;
  onClose: () => void;
  onConfirm: (target: AcceptTarget) => void;
}) {
  const t = useTranslations("mapEditor.accept");
  const tCommon = useTranslations("common");
  // The words stay put while the dialog fades out after `target` clears.
  const [shown, setShown] = useState(target);
  if (target !== null && target !== shown) setShown(target);
  const count = shown?.ids.length ?? 0;

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent closeLabel={tCommon("close")}>
        <DialogHeader>
          <DialogTitle>{shown?.kind === "areas" ? t("areasTitle", { count }) : t("plotsTitle", { count })}</DialogTitle>
          <DialogDescription>
            {shown?.kind === "areas" ? t("areasDescription") : t("plotsDescription")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button onClick={() => target && onConfirm(target)}>{t("confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
