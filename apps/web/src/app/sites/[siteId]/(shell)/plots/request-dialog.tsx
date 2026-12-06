"use client";

import { MOBILE_PATTERN } from "@site-saathi/api/access/customers";
import { REQUEST_NOTE_MAX_LENGTH } from "@site-saathi/api/modules/requests/rules";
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
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

import type { SetAsidePlot } from "./set-aside-dialog";

type CreateResult = inferRouterOutputs<AppRouter>["requests"]["create"];

type RequestDialogProps = {
  siteId: string;
  plot: SetAsidePlot | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Staff and brokers name the buyer with the Walk in fields; a customer sends for their own buyer record (AC-6). */
  forBuyer: boolean;
};

/**
 * Request this plot (AC-6): a customer adds an optional note and sends for their own buyer record; staff and brokers
 * also enter the buyer's mobile and name, found or created by mobile as at Walk in. A refusal reads in words inside
 * the dialog; a sent request closes it and shows in the plot panel.
 */
export function RequestDialog({ siteId, plot, open, onOpenChange, forBuyer }: RequestDialogProps) {
  const t = useTranslations("plots");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("request.cancel")}>
        {plot ? (
          // A closed dialog unmounts its form, so each opening starts empty: no buyer carries over to the next.
          <RequestForm
            key={plot.id}
            siteId={siteId}
            plot={plot}
            forBuyer={forBuyer}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RequestForm({
  siteId,
  plot,
  forBuyer,
  onDone,
}: {
  siteId: string;
  plot: SetAsidePlot;
  forBuyer: boolean;
  onDone: () => void;
}) {
  const t = useTranslations("plots");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [note, setNote] = useState("");
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<{ mobile?: string; name?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const send = useMutation(trpc.requests.create.mutationOptions());

  const refusalOf = (result: Exclude<CreateResult, { outcome: "sent" }>): string => {
    switch (result.outcome) {
      case "not_set_aside":
        return t("request.refused.notSetAside", { number: result.plotNumber });
      case "already_requested":
        return t("request.refused.alreadyRequested");
      case "request_limit":
        return t("request.refused.requestLimit", { numbers: result.plotNumbers.join(", ") });
      case "site_not_open":
        return t("request.refused.siteNotOpen");
    }
  };

  const submit = () => {
    setFailure(null);
    if (forBuyer) {
      const next = {
        mobile: MOBILE_PATTERN.test(mobile) ? undefined : t("request.mobileRequired"),
        name: name.trim() ? undefined : t("request.nameRequired"),
      };
      setErrors(next);
      if (next.mobile || next.name) return;
    }
    send.mutate(
      {
        siteId,
        plotId: plot.id,
        note: note.trim() || undefined,
        ...(forBuyer ? { buyer: { mobile, name: name.trim() } } : {}),
      },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.requests.list.pathKey() });
          if (result.outcome !== "sent") {
            setFailure(refusalOf(result));
            return;
          }
          toast.success(t("request.sentToast", { number: plot.number }));
          onDone();
        },
        onError: (error) => {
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
        <DialogTitle>{t(forBuyer ? "request.forBuyerTitle" : "request.title", { number: plot.number })}</DialogTitle>
        <DialogDescription>{t(forBuyer ? "request.forBuyerDescription" : "request.description")}</DialogDescription>
      </DialogHeader>

      <FieldGroup>
        {forBuyer ? (
          <>
            <Field data-invalid={errors.mobile ? true : undefined}>
              <FieldLabel htmlFor={`${id}-mobile`} required>
                {t("request.mobile")}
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
                {t("request.name")}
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
              <FieldDescription id={`${id}-name-hint`}>{t("request.nameHint")}</FieldDescription>
              <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
            </Field>
          </>
        ) : null}
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>{t("request.note")}</FieldLabel>
          <Textarea
            id={`${id}-note`}
            value={note}
            maxLength={REQUEST_NOTE_MAX_LENGTH}
            onChange={(event) => setNote(event.target.value)}
            aria-describedby={`${id}-note-hint`}
          />
          <FieldDescription id={`${id}-note-hint`}>{t("request.noteHint")}</FieldDescription>
        </Field>
      </FieldGroup>

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("request.cancel")}
        </Button>
        <Button type="submit" loading={send.isPending}>
          {send.isPending ? t("request.sending") : t("request.send")}
        </Button>
      </DialogFooter>
    </form>
  );
}
