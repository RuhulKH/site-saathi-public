"use client";

import { NOTE_MAX_LENGTH } from "@site-saathi/api/modules/bookings/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, CircleCheckIcon, InfoIcon, PrinterIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import z from "zod";

import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { BOOKING_STATUS_KEYS } from "@/i18n/schedule-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

import { AmountDisplay } from "./amount-display";
import { ReceiptLayout } from "./receipt-layout";
import { PrintReceiptButton, receiptLayoutProps, useReceiptPrint } from "./receipt-view";

type CollectResult = inferRouterOutputs<AppRouter>["payments"]["collect"];
type Collected = Extract<CollectResult, { outcome: "collected" }>;

type Values = { amountPaise: bigint | null; note: string };

/** The Collect payment tab's quick fills (AC-12): what is overdue now, and what is left on the next due row. */
export type QuickFills = { overduePaise: bigint; nextDuePaise: bigint | null };

/**
 * Collect payment on the booking page and the Counter's Collect payment tab (spec 0011, AC-5, AC-12): an amount
 * and an optional note, applied to the oldest dues first by the server. One `clientRef` is made per entry and
 * kept across every retry until it succeeds, so a resend never takes the cash twice; the typed values survive a
 * refusal. More than the balance shows the balance as it is now. Success shows the receipt, ready to print.
 * `unavailable` says why the booking takes no payment now (not active, or no plan); a receipt already on screen
 * stays, so the payment that completes a booking can still be printed after the booking refreshes.
 */
export function CollectForm({
  siteId,
  bookingId,
  balancePaise,
  quickFills,
  unavailable,
}: {
  siteId: string;
  bookingId: string;
  balancePaise: bigint;
  quickFills?: QuickFills;
  unavailable?: string | null;
}) {
  const [entry, setEntry] = useState(0);
  const [result, setResult] = useState<Collected | null>(null);
  if (result) {
    return (
      <CollectedReceipt
        siteId={siteId}
        result={result}
        onNext={() => {
          setResult(null);
          setEntry((n) => n + 1);
        }}
      />
    );
  }
  if (unavailable) {
    return (
      <Alert variant="info">
        <InfoIcon aria-hidden="true" />
        <AlertDescription>{unavailable}</AlertDescription>
      </Alert>
    );
  }
  // A new key makes a new entry: fresh values and a fresh clientRef.
  return (
    <CollectEntry
      key={entry}
      siteId={siteId}
      bookingId={bookingId}
      balancePaise={balancePaise}
      quickFills={quickFills}
      onCollected={setResult}
    />
  );
}

function CollectEntry({
  siteId,
  bookingId,
  balancePaise,
  quickFills,
  onCollected,
}: {
  siteId: string;
  bookingId: string;
  balancePaise: bigint;
  quickFills?: QuickFills;
  onCollected: (result: Collected) => void;
}) {
  const t = useTranslations("schedule.collect");
  const tb = useTranslations("booking");
  const ts = useTranslations("schedule.booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [clientRef] = useState(() => crypto.randomUUID());
  const [failure, setFailure] = useState<string | null>(null);
  /** The balance the server answered with on `amount_above_balance`, shown under the amount. */
  const [serverBalance, setServerBalance] = useState<bigint | null>(null);
  const collect = useMutation(trpc.payments.collect.mutationOptions());
  // The booking, and the lists that show its balance or its rows (the Collect tab's search, the Dues page).
  const refreshBooking = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.bookings.detail.queryKey({ siteId, bookingId }) }),
      queryClient.invalidateQueries({ queryKey: trpc.bookings.search.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.dues.list.pathKey() }),
    ]);
  const fills = quickFills
    ? [
        ...(quickFills.overduePaise > 0n
          ? [
              {
                key: "overdue",
                label: t("fillOverdue", { amount: formatMoney(quickFills.overduePaise) }),
                paise: quickFills.overduePaise,
              },
            ]
          : []),
        ...(quickFills.nextDuePaise !== null && quickFills.nextDuePaise > 0n
          ? [
              {
                key: "next",
                label: t("fillNextDue", { amount: formatMoney(quickFills.nextDuePaise) }),
                paise: quickFills.nextDuePaise,
              },
            ]
          : []),
      ]
    : [];

  const send = (values: Values) => {
    if (values.amountPaise === null) return;
    setFailure(null);
    setServerBalance(null);
    collect.mutate(
      { siteId, bookingId, clientRef, amountPaise: values.amountPaise, note: values.note.trim() || undefined },
      {
        onSuccess: (answer) => {
          switch (answer.outcome) {
            case "collected":
              void refreshBooking();
              onCollected(answer);
              return;
            case "amount_above_balance":
              setServerBalance(answer.balancePaise);
              void refreshBooking();
              return;
            case "booking_not_active":
              setFailure(t("notActive", { status: ts(BOOKING_STATUS_KEYS[answer.status]) }));
              void refreshBooking();
              return;
            case "no_plan":
              setFailure(t("noPlan"));
          }
        },
        onError: (error) => {
          const reason = bookingErrorOf(error);
          if (reason) {
            setFailure(tb(BOOKING_ERROR_MESSAGE_KEYS[reason]));
            return;
          }
          // The typed values and the clientRef stay, so Retry is the same entry.
          toast.error(t("errors.failed"), { action: { label: t("errors.retry"), onClick: () => send(values) } });
        },
      },
    );
  };

  const schema = z.object({
    amountPaise: z
      .custom<bigint | null>((value) => typeof value === "bigint" && value > 0n, t("errors.amountRequired"))
      .refine((value) => value === null || balancePaise >= value, {
        message: t("errors.aboveBalance", { balance: formatMoney(balancePaise) }),
      }),
    note: z.string().max(NOTE_MAX_LENGTH),
  });

  const form = useForm({
    defaultValues: { amountPaise: null, note: "" } as Values,
    validators: { onSubmit: schema },
    onSubmit: ({ value }) => send(value),
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <form.Subscribe selector={(state) => state.values.amountPaise}>
        {(amount) => (
          <AmountDisplay paise={amount ?? 0n} caption={t("amount")} className="rounded-xl bg-muted px-4 py-5" />
        )}
      </form.Subscribe>

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup>
        <form.Field name="amountPaise">
          {(field) => {
            const errors = [
              ...field.state.meta.errors,
              ...(serverBalance === null
                ? []
                : [{ message: t("errors.aboveBalance", { balance: formatMoney(serverBalance) }) }]),
            ];
            const invalid = errors.length > 0;
            return (
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor={`${id}-amount`} required>
                  {t("amount")}
                </FieldLabel>
                <MoneyInput
                  id={`${id}-amount`}
                  required
                  value={field.state.value}
                  onValueChange={(value) => {
                    setServerBalance(null);
                    field.handleChange(value);
                  }}
                  onBlur={field.handleBlur}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${id}-amount-hint ${id}-amount-error` : `${id}-amount-hint`}
                />
                <FieldDescription id={`${id}-amount-hint`}>
                  {t("amountHint", { balance: formatMoney(serverBalance ?? balancePaise) })}
                </FieldDescription>
                <FieldError id={`${id}-amount-error`} errors={errors} />
                {fills.length > 0 ? (
                  <div role="group" aria-labelledby={`${id}-fill`} className="flex flex-wrap items-center gap-2">
                    <span id={`${id}-fill`} className="text-sm text-muted-foreground">
                      {t("quickFill")}
                    </span>
                    {fills.map((fill) => (
                      <Button
                        key={fill.key}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setServerBalance(null);
                          field.handleChange(fill.paise);
                        }}
                      >
                        {fill.label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="note">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={`${id}-note`}>{t("note")}</FieldLabel>
              <Textarea
                id={`${id}-note`}
                maxLength={NOTE_MAX_LENGTH}
                className="min-h-16"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-describedby={`${id}-note-hint`}
              />
              <FieldDescription id={`${id}-note-hint`}>{t("noteHint")}</FieldDescription>
            </Field>
          )}
        </form.Field>
      </FieldGroup>

      <Button type="submit" size="lg" loading={collect.isPending}>
        {collect.isPending ? (
          t("collecting")
        ) : (
          <>
            <PrinterIcon data-icon="inline-start" aria-hidden="true" />
            {t("submit")}
          </>
        )}
      </Button>
    </form>
  );
}

/** A collection's receipt (AC-13): the original prints once, then every print is a recorded duplicate. */
function CollectedReceipt({ siteId, result, onNext }: { siteId: string; result: Collected; onNext: () => void }) {
  const t = useTranslations("schedule.collect");
  const tc = useTranslations("counter");
  const printing = useReceiptPrint({ siteId, paymentId: result.payment.id, initialCopy: result.receipt.copy });
  const heading = useRef<HTMLHeadingElement>(null);

  // The outcome is the next thing to read: move focus to it.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <div className="flex flex-col gap-5">
      <Alert variant="success" role="status" className="print:hidden">
        <CircleCheckIcon aria-hidden="true" />
        <AlertTitle>
          <h3 ref={heading} tabIndex={-1} className="outline-none">
            {t("done")}
          </h3>
        </AlertTitle>
        <AlertDescription>{result.payment.receiptNumber}</AlertDescription>
      </Alert>
      {result.replayed ? (
        <Alert variant="info" className="print:hidden">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>{tc("result.replayed")}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintReceiptButton onPrint={printing.print} pending={printing.pending} />
        {result.bookingStatus === "active" ? (
          <Button variant="outline" onClick={onNext}>
            {t("another")}
          </Button>
        ) : null}
      </div>
      <ReceiptLayout {...receiptLayoutProps(result.receipt, printing.copy)} />
    </div>
  );
}
