"use client";

import { STAFF_RELEASE_REASONS, type StaffReleaseReason } from "@site-saathi/api/modules/bookings/rules";
import { formatMoney } from "@site-saathi/i18n/format";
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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@site-saathi/ui/components/field";
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { BOOKING_ERROR_MESSAGE_KEYS, RELEASE_REASON_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

import type { ReceiptData } from "./receipt-view";

/**
 * `restoreStatus`: the set aside status the plot goes back to (spec 0014, AC-16), else it goes back to Available.
 * `tokenPaise`: the token paid on it (spec 0016, AC-7): staff then choose to refund it now or leave it Refund due.
 */
export type ReleasableHold = {
  id: string;
  plotNumber: string;
  restoreStatus?: PlotStatus | null;
  tokenPaise?: bigint;
};

/** Spec 0016, AC-7: the refund a release wrote with Refund now, and its receipt to print. */
export type ReleasedRefund = { paymentId: string; receiptNumber: string; receipt: ReceiptData };

type ReleaseHoldDialogProps = {
  siteId: string;
  /** The hold to end; keep the last one while the dialog closes. */
  hold: ReleasableHold | null;
  /** A customer confirms their own release; staff choose a reason (AC-9). */
  mode: "customer" | "staff";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a release; with the refund when staff chose Refund now (spec 0016). */
  onReleased?: (refund?: ReleasedRefund) => void;
};

/**
 * Ends an active hold (`holds.release`). A customer just confirms; staff pick a reason from the list
 * and write a note for Other. An already ended hold closes with a note that nothing changed. Spec 0016, AC-7: on a
 * hold with a token, staff also choose, with no default, to refund it now or leave it Refund due.
 */
export function ReleaseHoldDialog({ siteId, hold, mode, open, onOpenChange, onReleased }: ReleaseHoldDialogProps) {
  const t = useTranslations("booking");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("panel.close")}>
        {hold ? (
          // A new hold starts a new form.
          <ReleaseForm
            key={hold.id}
            siteId={siteId}
            hold={hold}
            mode={mode}
            onDone={(released, refund) => {
              onOpenChange(false);
              if (released) onReleased?.(refund);
            }}
            onCancel={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ReleaseForm({
  siteId,
  hold,
  mode,
  onDone,
  onCancel,
}: {
  siteId: string;
  hold: ReleasableHold;
  mode: "customer" | "staff";
  onDone: (released: boolean, refund?: ReleasedRefund) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("booking");
  const tAll = useTranslations();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const restore = hold.restoreStatus ? tAll(STATUS_MESSAGE_KEYS[hold.restoreStatus]) : null;
  const [reason, setReason] = useState<StaffReleaseReason | null>(null);
  const [note, setNote] = useState("");
  // Spec 0016, AC-7: staff on a token hold refund it now or leave it Refund due; one clientRef per dialog.
  const token = mode === "staff" && hold.tokenPaise && hold.tokenPaise > 0n ? hold.tokenPaise : null;
  const [tokenChoice, setTokenChoice] = useState<"refund" | "due" | null>(null);
  const [refundRef] = useState(() => crypto.randomUUID());
  const [errors, setErrors] = useState<{ reason?: string; note?: string; token?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const release = useMutation(trpc.holds.release.mutationOptions());

  const submit = () => {
    setFailure(null);
    if (mode === "staff") {
      const next = {
        reason: reason ? undefined : t("release.reasonRequired"),
        note: reason === "other" && note.trim() === "" ? t("release.noteRequired") : undefined,
        token: token !== null && tokenChoice === null ? t("release.tokenChoiceRequired") : undefined,
      };
      setErrors(next);
      if (next.reason || next.note || next.token) return;
    }
    release.mutate(
      {
        siteId,
        holdId: hold.id,
        ...(mode === "staff" ? { reason: reason ?? undefined, note: note.trim() || undefined } : {}),
        ...(token !== null && tokenChoice === "refund" ? { refundNow: { clientRef: refundRef } } : {}),
      },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.holds.listActive.pathKey() });
          if (result.outcome === "released") {
            toast.success(t("release.released", { number: hold.plotNumber }));
            onDone(true, result.refund);
          } else if (result.outcome === "token_paid") {
            // Spec 0016, AC-7: a buyer or broker cannot release a hold with a token; the counter does.
            setFailure(t("release.tokenPaid"));
          } else {
            toast(t("release.notActive"));
            onDone(false);
          }
        },
        onError: (error) => {
          const reasonCode = bookingErrorOf(error);
          setFailure(t(reasonCode ? BOOKING_ERROR_MESSAGE_KEYS[reasonCode] : "errors.failed"));
        },
      },
    );
  };

  const reasonError = errors.reason;
  const noteError = errors.note;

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
        <DialogTitle>{t("release.confirmTitle", { number: hold.plotNumber })}</DialogTitle>
        <DialogDescription>
          {restore
            ? t(mode === "staff" ? "release.confirmStaffRestore" : "release.confirmCustomerRestore", {
                status: restore,
              })
            : t(mode === "staff" ? "release.confirmStaff" : "release.confirmCustomer")}
        </DialogDescription>
      </DialogHeader>

      {mode === "staff" ? (
        <FieldGroup>
          <FieldSet data-invalid={reasonError ? true : undefined}>
            <FieldLegend id={`${id}-reason`}>{t("release.reasonLegend")}</FieldLegend>
            <RadioGroup
              aria-labelledby={`${id}-reason`}
              aria-describedby={reasonError ? `${id}-reason-error` : undefined}
              aria-invalid={reasonError ? true : undefined}
              value={reason}
              onValueChange={(value) => setReason(value as StaffReleaseReason)}
            >
              {STAFF_RELEASE_REASONS.map((value) => (
                <Field key={value} orientation="horizontal">
                  <RadioGroupItem id={`${id}-${value}`} value={value} />
                  <FieldLabel htmlFor={`${id}-${value}`}>{t(RELEASE_REASON_MESSAGE_KEYS[value])}</FieldLabel>
                </Field>
              ))}
            </RadioGroup>
            <FieldError id={`${id}-reason-error`}>{reasonError}</FieldError>
          </FieldSet>
          <Field data-invalid={noteError ? true : undefined}>
            <FieldLabel htmlFor={`${id}-note`} required={reason === "other"}>
              {t("release.note")}
            </FieldLabel>
            <Textarea
              id={`${id}-note`}
              value={note}
              maxLength={500}
              required={reason === "other"}
              onChange={(event) => setNote(event.target.value)}
              aria-invalid={noteError ? true : undefined}
              aria-describedby={noteError ? `${id}-note-hint ${id}-note-error` : `${id}-note-hint`}
            />
            <FieldDescription id={`${id}-note-hint`}>{t("release.noteHint")}</FieldDescription>
            <FieldError id={`${id}-note-error`}>{noteError}</FieldError>
          </Field>
          {token !== null ? (
            <FieldSet data-invalid={errors.token ? true : undefined}>
              <FieldLegend id={`${id}-token`}>{t("release.tokenLegend", { amount: formatMoney(token) })}</FieldLegend>
              <FieldDescription id={`${id}-token-hint`}>{t("release.tokenHint")}</FieldDescription>
              <RadioGroup
                aria-labelledby={`${id}-token`}
                aria-describedby={errors.token ? `${id}-token-hint ${id}-token-error` : `${id}-token-hint`}
                aria-invalid={errors.token ? true : undefined}
                value={tokenChoice}
                onValueChange={(value) => setTokenChoice(value as "refund" | "due")}
              >
                <Field orientation="horizontal">
                  <RadioGroupItem id={`${id}-refund`} value="refund" />
                  <FieldLabel htmlFor={`${id}-refund`}>
                    {t("release.refundNow", { amount: formatMoney(token) })}
                  </FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <RadioGroupItem id={`${id}-due`} value="due" />
                  <FieldLabel htmlFor={`${id}-due`}>{t("release.leaveDue")}</FieldLabel>
                </Field>
              </RadioGroup>
              <FieldError id={`${id}-token-error`}>{errors.token}</FieldError>
            </FieldSet>
          ) : null}
        </FieldGroup>
      ) : null}

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("release.keep")}
        </Button>
        <Button type="submit" variant="destructive" loading={release.isPending}>
          {release.isPending ? t("release.releasing") : t("release.confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
