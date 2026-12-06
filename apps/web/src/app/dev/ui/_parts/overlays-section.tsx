"use client";

import { Button } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@site-saathi/ui/components/dialog";
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@site-saathi/ui/components/sheet";
import { toast } from "@site-saathi/ui/components/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@site-saathi/ui/components/tooltip";
import { SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { AmountDisplay } from "@/components/domain/amount-display";
import { AreaText } from "@/components/domain/area-text";
import { MoneyText } from "@/components/domain/money-text";
import { StatusBadge } from "@/components/domain/status-badge";

import { GallerySection, Specimen } from "./gallery-section";

function PlotDetails({ side }: { side: "bottom" | "responsive" }) {
  const t = useTranslations("dev.overlays");
  const money = useTranslations("money");
  const common = useTranslations("common");
  const receipt = useTranslations("receipt");

  return (
    <SheetContent side={side} closeLabel={common("close")}>
      <SheetHeader>
        <SheetTitle>{t("sheetTitle")}</SheetTitle>
        <SheetDescription>{t("sheetDescription")}</SheetDescription>
      </SheetHeader>
      <SheetBody>
        <StatusBadge status="held" />
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-base">
          <dt className="text-muted-foreground">{receipt("area")}</dt>
          <dd className="text-right font-semibold text-heading">
            <AreaText sqFt={1200} />
          </dd>
          <dt className="text-muted-foreground">{money("basePrice")}</dt>
          <dd className="text-right font-semibold text-heading">
            <MoneyText paise={18_00_000_00n} />
          </dd>
        </dl>
        <AmountDisplay paise={1_00_000_00n} caption={money("bookingAmount")} className="rounded-xl bg-muted py-4" />
      </SheetBody>
      <SheetFooter>
        <SheetClose render={<Button variant="outline" />}>{t("dialogCancel")}</SheetClose>
        <Button variant="claim" size="lg">
          {t("sheetAction")}
        </Button>
      </SheetFooter>
    </SheetContent>
  );
}

export function OverlaysSection() {
  const t = useTranslations("dev.overlays");
  const g = useTranslations("dev.gallery");
  const common = useTranslations("common");

  return (
    <GallerySection id="overlays" title={g("sections.overlays")}>
      <div className="grid gap-8 md:grid-cols-2">
        <Specimen title={t("dialog")}>
          <Dialog>
            <DialogTrigger render={<Button variant="outline" />}>{t("dialogTrigger")}</DialogTrigger>
            <DialogContent closeLabel={common("close")}>
              <DialogHeader>
                <DialogTitle>{t("dialogTitle")}</DialogTitle>
                <DialogDescription>{t("dialogDescription")}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>{t("dialogCancel")}</DialogClose>
                <DialogClose render={<Button variant="claim" />}>{t("dialogConfirm")}</DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Specimen>

        <Specimen title={t("sheet")}>
          <div className="flex flex-col items-start gap-3">
            <Sheet>
              <SheetTrigger render={<Button variant="outline" />}>{t("sheetTrigger")}</SheetTrigger>
              <PlotDetails side="responsive" />
            </Sheet>
            <Sheet>
              <SheetTrigger render={<Button variant="outline" />}>{t("sheetBottomTrigger")}</SheetTrigger>
              <PlotDetails side="bottom" />
            </Sheet>
          </div>
        </Specimen>

        <Specimen title={t("tooltip")}>
          <Tooltip>
            <TooltipTrigger render={<Button variant="outline" size="icon" aria-label={t("tooltipTrigger")} />}>
              <SearchIcon aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{t("tooltipContent")}</TooltipContent>
          </Tooltip>
        </Specimen>

        <Specimen title={t("toast")}>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" onClick={() => toast.success(t("toastSuccessText"))}>
              {t("toastSuccess")}
            </Button>
            <Button variant="outline" onClick={() => toast.info(t("toastInfoText"))}>
              {t("toastInfo")}
            </Button>
            <Button variant="outline" onClick={() => toast.error(t("toastErrorText"))}>
              {t("toastError")}
            </Button>
          </div>
        </Specimen>
      </div>
    </GallerySection>
  );
}
