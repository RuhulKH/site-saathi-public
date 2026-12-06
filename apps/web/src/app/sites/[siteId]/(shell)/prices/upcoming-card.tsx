"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CalendarClockIcon, CircleAlertIcon, Undo2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import { RateCard } from "./rate-card";

type Upcoming = NonNullable<inferRouterOutputs<AppRouter>["prices"]["overview"]["upcoming"]>;

/**
 * The version scheduled to take effect (spec 0010, AC-1, AC-8): when, who scheduled it, and its rates.
 * Builder admins may withdraw it after a confirmation on the page; only `price_list.view` holders see it.
 */
export function UpcomingCard({ siteId, upcoming, canEdit }: { siteId: string; upcoming: Upcoming; canEdit: boolean }) {
  const t = useTranslations("prices");
  const [confirming, setConfirming] = useState(false);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle className="flex items-center gap-2 text-lg font-semibold text-heading">
            <CalendarClockIcon aria-hidden="true" className="size-5 text-primary" />
            {t("upcoming.title")}
          </CardTitle>
          <Badge variant="info">{t("version", { version: upcoming.version })}</Badge>
        </div>
        {upcoming.effectiveFrom ? (
          <CardDescription>
            {t("upcoming.takesEffect", { date: formatDateTime(upcoming.effectiveFrom) })}
            {upcoming.publishedByName ? <> {t("upcoming.scheduledBy", { name: upcoming.publishedByName })}</> : null}
          </CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {upcoming.note ? (
          <p className="rounded-lg bg-muted px-3 py-2 text-base text-heading">
            <span className="sr-only">{t("rateCard.note")} </span>
            {upcoming.note}
          </p>
        ) : null}
        <RateCard
          baseRatePaisePerSqft={upcoming.baseRatePaisePerSqft}
          premiums={upcoming.premiums}
          charges={upcoming.charges}
        />
      </CardContent>
      {canEdit ? (
        <CardFooter className="justify-end">
          <Button variant="outline" onClick={() => setConfirming(true)}>
            <Undo2Icon data-icon="inline-start" aria-hidden="true" />
            {t("upcoming.withdraw")}
          </Button>
        </CardFooter>
      ) : null}
      {canEdit ? (
        <WithdrawDialog siteId={siteId} upcoming={upcoming} open={confirming} onOpenChange={setConfirming} />
      ) : null}
    </Card>
  );
}

function WithdrawDialog({
  siteId,
  upcoming,
  open,
  onOpenChange,
}: {
  siteId: string;
  upcoming: Upcoming;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("prices");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const withdraw = useMutation(trpc.prices.withdraw.mutationOptions());

  const onWithdraw = () => {
    setFailure(null);
    withdraw.mutate(
      { siteId, priceListId: upcoming.id },
      {
        onSuccess: (result) => {
          if (result.outcome === "not_upcoming") {
            setFailure(t("upcoming.notUpcoming"));
            return;
          }
          onOpenChange(false);
          toast.success(t("upcoming.withdrawn", { version: upcoming.version }));
        },
        onError: (error) => setFailure(t(isSiteClosed(error) ? "siteClosed" : "upcoming.failed")),
        onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.prices.pathKey() }),
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setFailure(null);
        onOpenChange(next);
      }}
    >
      <DialogContent closeLabel={tBooking("panel.close")}>
        <DialogHeader>
          <DialogTitle>{t("upcoming.withdrawTitle", { version: upcoming.version })}</DialogTitle>
          <DialogDescription>{t("upcoming.withdrawDescription")}</DialogDescription>
        </DialogHeader>
        {failure ? (
          <Alert variant="destructive" role="alert">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("upcoming.keep")}</DialogClose>
          <Button variant="destructive" loading={withdraw.isPending} onClick={onWithdraw}>
            {withdraw.isPending ? t("upcoming.withdrawing") : t("upcoming.withdrawConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
