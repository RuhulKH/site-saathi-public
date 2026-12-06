"use client";

import { MOBILE_PATTERN } from "@site-saathi/api/access/customers";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, HandIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { LiveAlert } from "@/components/domain/live-alert";
import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { accessFailureOf } from "@/lib/access-errors";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

import type { SetAsidePlot } from "./set-aside-dialog";

type HoldResult = inferRouterOutputs<AppRouter>["holds"]["createForBuyer"];
type LostHold = Extract<HoldResult, { outcome: "just_taken" | "not_available" | "hold_limit" }>;

type BrokerHoldDialogProps = {
  siteId: string;
  plot: SetAsidePlot | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * Hold for a buyer, for a broker on their own allocated plot (spec 0015, AC-8, AC-9): the buyer's mobile and name,
 * found or created by mobile as at Walk in. A lost race or the buyer's other hold reads as the claim banner; a plot no
 * longer allocated to them (a stale screen) reads "Plot N is not allocated to you."
 */
export function BrokerHoldDialog({ siteId, plot, open, onOpenChange }: BrokerHoldDialogProps) {
  const t = useTranslations("allocations");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("holdDialog.cancel")}>
        {plot ? (
          // A closed dialog unmounts its form, so each opening starts empty: no buyer carries over.
          <BrokerHoldForm key={plot.id} siteId={siteId} plot={plot} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function BrokerHoldForm({ siteId, plot, onDone }: { siteId: string; plot: SetAsidePlot; onDone: () => void }) {
  const t = useTranslations("allocations");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<{ mobile?: string; name?: string }>({});
  const [lost, setLost] = useState<LostHold | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const hold = useMutation(trpc.holds.createForBuyer.mutationOptions());

  const submit = () => {
    setFailure(null);
    setLost(null);
    const next = {
      mobile: MOBILE_PATTERN.test(mobile) ? undefined : t("holdDialog.mobileRequired"),
      name: name.trim() ? undefined : t("holdDialog.nameRequired"),
    };
    setErrors(next);
    if (next.mobile || next.name) return;
    hold.mutate(
      { siteId, plotId: plot.id, buyer: { mobile, name: name.trim() } },
      {
        onSuccess: (result) => {
          // The plot event follows within a second; these make the change show at once.
          void queryClient.invalidateQueries({ queryKey: trpc.holds.listActive.pathKey() });
          void queryClient.invalidateQueries({ queryKey: trpc.plots.statusSnapshot.queryKey({ siteId }) });
          if (result.outcome === "held") {
            toast.success(t("holdDialog.held", { number: result.hold.plotNumber }));
            onDone();
            return;
          }
          // A broker is always credited themselves, so `broker_not_on_plot` never comes back to them, and sends no token,
          // so neither does `tokens_off` (spec 0016).
          if (result.outcome === "broker_not_on_plot" || result.outcome === "tokens_off")
            setFailure(tBooking("errors.failed"));
          // Spec 0016, AC-12: they hold as many plots as the site lets a broker hold at once.
          else if (result.outcome === "broker_hold_cap") setFailure(t("holdDialog.holdCap", { cap: result.cap }));
          else setLost(result);
        },
        onError: (error) => {
          if (accessFailureOf(error)?.reason === "not_owner") {
            // The allocation ended since the board showed it: the marks refresh with the dialog's words.
            void queryClient.invalidateQueries({ queryKey: trpc.allocations.pathKey() });
            setFailure(t("holdDialog.notAllocated", { number: plot.number }));
            return;
          }
          const reason = bookingErrorOf(error);
          setFailure(tBooking(reason ? BOOKING_ERROR_MESSAGE_KEYS[reason] : "errors.failed"));
        },
      },
    );
  };

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("holdDialog.title", { number: plot.number })}</DialogTitle>
        <DialogDescription>{t("holdDialog.description")}</DialogDescription>
      </DialogHeader>

      <FieldGroup>
        <Field data-invalid={errors.mobile ? true : undefined}>
          <FieldLabel htmlFor={`${id}-mobile`} required>
            {t("holdDialog.mobile")}
          </FieldLabel>
          <PhoneInput
            id={`${id}-mobile`}
            required
            value={mobile}
            onValueChange={(digits) => {
              setMobile(digits);
              setErrors((current) => ({ ...current, mobile: undefined }));
            }}
            aria-invalid={errors.mobile ? true : undefined}
            aria-describedby={errors.mobile ? `${id}-mobile-error` : undefined}
          />
          <FieldError id={`${id}-mobile-error`}>{errors.mobile}</FieldError>
        </Field>
        <Field data-invalid={errors.name ? true : undefined}>
          <FieldLabel htmlFor={`${id}-name`} required>
            {t("holdDialog.name")}
          </FieldLabel>
          <Input
            id={`${id}-name`}
            required
            autoComplete="off"
            maxLength={120}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setErrors((current) => ({ ...current, name: undefined }));
            }}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? `${id}-name-hint ${id}-name-error` : `${id}-name-hint`}
          />
          <FieldDescription id={`${id}-name-hint`}>{t("holdDialog.nameHint")}</FieldDescription>
          <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
        </Field>
      </FieldGroup>

      {lost ? (
        <LiveAlert
          announce
          reason={lost.outcome}
          plotNumber={lost.outcome === "hold_limit" ? lost.heldPlotNumber : lost.plotNumber}
        />
      ) : null}
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("holdDialog.cancel")}
        </Button>
        <Button type="submit" variant="claim" loading={hold.isPending}>
          {hold.isPending ? (
            t("holdDialog.holding")
          ) : (
            <>
              <HandIcon data-icon="inline-start" aria-hidden="true" />
              {t("holdDialog.hold")}
            </>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}
