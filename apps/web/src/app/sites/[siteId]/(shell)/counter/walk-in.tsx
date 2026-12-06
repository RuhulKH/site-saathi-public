"use client";

import type { BuyerFields } from "@site-saathi/api/modules/bookings/schema";
import type { BoardPlot } from "@site-saathi/api/modules/plots/service";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { isValidMobile } from "@site-saathi/ui/lib/form-values";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useForm, useStore } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, HandCoinsIcon, HandIcon, UserRoundCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import z from "zod";

import { AreaText } from "@/components/domain/area-text";
import { LiveAlert } from "@/components/domain/live-alert";
import { StatusBadge } from "@/components/domain/status-badge";
import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

import { BrokerField, usePlotBrokers } from "./broker-field";
import type { TokenTaken } from "./token-result";

type HoldResult = inferRouterOutputs<AppRouter>["holds"]["createForBuyer"];

type WalkInProps = {
  siteId: string;
  plots: readonly BoardPlot[];
  statusOf: (plotId: string) => PlotStatus | undefined;
  /** A builder admin may hold or book a Reserved or Owner share plot directly (spec 0014, AC-15). */
  takesSetAside?: boolean;
  /** A plot chosen on the board (Hold for a buyer, Book now). */
  initialPlotNumber?: string;
  /**
   * Spec 0016, AC-5: the site's token when it takes tokens and the caller may take cash (staff and builder admins),
   * for Hold with token; null hides it.
   */
  tokenPaise?: bigint | null;
  onHeld: (holdId: string) => void;
  /** Spec 0016, AC-5: a Hold with token went through; its receipt prints next. */
  onTokenHeld?: (taken: TokenTaken) => void;
  /** Spec 0016, AC-8: staff and builder admins see a returning buyer's Refund due tokens. */
  showsRefunds?: boolean;
  /** Spec 0015, AC-11: `brokerId` is the plot's live broker staff chose to credit, or null. */
  onBookNow: (entry: { plot: { id: string; number: string }; buyer: BuyerFields; brokerId: string | null }) => void;
  onCancel: () => void;
};

type Values = { plotNumber: string; mobile: string; name: string; address: string; email: string };

const findPlot = (plots: readonly BoardPlot[], number: string) => {
  const wanted = number.trim().toLowerCase();
  return wanted === "" ? undefined : plots.find((plot) => plot.number.toLowerCase() === wanted);
};

/**
 * Walk in (spec 0005, AC-4, AC-6, AC-18): an Available plot by number, the buyer by mobile (a
 * returning buyer's saved name shows to confirm and stays unchanged; a new one needs a name), an
 * optional address and email, then Hold, or Book now, which continues to the cash entry.
 */
export function WalkIn({
  siteId,
  plots,
  statusOf,
  takesSetAside = false,
  initialPlotNumber,
  tokenPaise = null,
  showsRefunds = false,
  onHeld,
  onTokenHeld,
  onBookNow,
  onCancel,
}: WalkInProps) {
  const t = useTranslations("counter");
  const tb = useTranslations("booking");
  const tAllocations = useTranslations("allocations");
  const ts = useTranslations();
  const trpc = useTRPC();
  const id = useId();
  const intent = useRef<"hold" | "token" | "book">("hold");
  // Spec 0016, AC-5: one per walk in entry, kept across retries, so a resent Hold with token never takes cash twice.
  const [tokenRef] = useState(() => crypto.randomUUID());
  const [lost, setLost] = useState<Exclude<
    HoldResult,
    { outcome: "held" | "broker_not_on_plot" | "tokens_off" | "broker_hold_cap" }
  > | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const hold = useMutation(trpc.holds.createForBuyer.mutationOptions());
  /** Which hold is on its way, for its button's pending words: with a token or without. */
  const holdingWithToken = hold.isPending && hold.variables?.token !== undefined;

  const [mobile, setMobile] = useState("");
  const lookup = useQuery({
    ...trpc.customers.lookupByMobile.queryOptions({ siteId, mobile }),
    enabled: isValidMobile(mobile),
  });
  const known = isValidMobile(mobile) ? (lookup.data ?? null) : null;
  // Spec 0016, AC-8: the buyer's tokens to pay back on this site, found by the mobile typed.
  const dueRefunds = useQuery({
    ...trpc.refunds.listDue.queryOptions({ siteId, q: mobile }),
    enabled: showsRefunds && isValidMobile(mobile),
  });
  const buyerRefunds =
    showsRefunds && isValidMobile(mobile)
      ? (dueRefunds.data?.refunds ?? []).filter((row) => row.customer.mobile === mobile)
      : [];
  const heading = useRef<HTMLHeadingElement>(null);
  // Walk in replaces the panel the staff member was on: start them at its title.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const plotError = (number: string) => {
    if (number.trim() === "") return t("walkInForm.plotRequired");
    const plot = findPlot(plots, number);
    if (!plot) return t("walkInForm.plotUnknown", { number: number.trim() });
    const status = statusOf(plot.id);
    // Spec 0014, AC-15: a builder admin may also take a Reserved or Owner share plot here, skipping the request.
    const takeable = status === "available" || (takesSetAside && (status === "reserved" || status === "owner_share"));
    if (status && !takeable)
      return t("walkInForm.plotNotAvailable", { number: plot.number, status: ts(STATUS_MESSAGE_KEYS[status]) });
    return undefined;
  };

  const form = useForm({
    defaultValues: { plotNumber: initialPlotNumber ?? "", mobile: "", name: "", address: "", email: "" } as Values,
    validators: {
      onSubmit: z.object({
        plotNumber: z.string().superRefine((value, ctx) => {
          const message = plotError(value);
          if (message) ctx.addIssue({ code: "custom", message });
        }),
        mobile: z.string().refine(isValidMobile, t("walkInForm.mobileInvalid")),
        // A returning buyer keeps their saved name, so only a new one needs it typed (AC-4).
        name: z.string().refine((value) => known !== null || value.trim() !== "", t("walkInForm.nameRequired")),
        address: z.string().max(500),
        email: z.union([z.literal(""), z.email(t("walkInForm.emailInvalid"))]),
      }),
    },
    onSubmit: ({ value }) => {
      const plot = findPlot(plots, value.plotNumber);
      if (!plot) return;
      const name = known?.name ?? value.name.trim();
      const buyer: BuyerFields = {
        mobile: value.mobile,
        name,
        address: value.address.trim() || undefined,
        email: value.email.trim() || undefined,
      };
      if (intent.current === "book") {
        onBookNow({ plot: { id: plot.id, number: plot.number }, buyer, brokerId });
        return;
      }
      setLost(null);
      setFailure(null);
      const withToken = intent.current === "token" && tokenPaise !== null;
      hold.mutate(
        {
          siteId,
          plotId: plot.id,
          buyer,
          brokerId: brokerId ?? undefined,
          ...(withToken ? { token: { clientRef: tokenRef } } : {}),
        },
        {
          onSuccess: (result) => {
            if (result.outcome === "held" && result.token && result.receipt) {
              onTokenHeld?.({
                holdId: result.hold.id,
                paymentId: result.token.paymentId,
                expiresAt: result.hold.expiresAt,
                replayed: result.replayed ?? false,
                receipt: result.receipt,
              });
            } else if (result.outcome === "held") {
              toast.success(t("walkInForm.held", { number: result.hold.plotNumber, name }));
              onHeld(result.hold.id);
            } else if (result.outcome === "broker_hold_cap") {
              // Spec 0016, AC-12: only a broker's own hold is capped, so staff never see this.
              setFailure(tb("errors.failed"));
            } else if (result.outcome === "tokens_off") {
              // Spec 0016: an admin cleared the token amount since this screen loaded.
              setFailure(t("hold.tokensOff"));
            } else if (result.outcome === "broker_not_on_plot") {
              // Spec 0015, AC-11: the broker staff named lost the plot meanwhile.
              setFailure(tAllocations("counter.brokerNotOnPlot"));
            } else {
              setLost(result);
            }
          },
          onError: (error) => {
            const reason = bookingErrorOf(error);
            if (reason) setFailure(tb(BOOKING_ERROR_MESSAGE_KEYS[reason]));
            else toast.error(tb("errors.failed"));
          },
        },
      );
    },
  });

  // Spec 0015, AC-11: the typed plot's live brokers, for the optional Broker field.
  const typedNumber = useStore(form.store, (state) => state.values.plotNumber);
  const [chosenBroker, setChosenBroker] = useState<string | null>(null);
  const { brokers, brokerId } = usePlotBrokers(siteId, findPlot(plots, typedNumber)?.id ?? null, chosenBroker);

  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <header className="flex flex-col gap-1">
        <h2 ref={heading} id={`${id}-title`} tabIndex={-1} className="text-xl font-semibold text-heading outline-none">
          {t("walkInForm.title")}
        </h2>
        <p className="text-base text-muted-foreground">{t("walkInForm.description")}</p>
      </header>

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

      <FieldGroup>
        <form.Field name="plotNumber">
          {(field) => {
            const invalid = field.state.meta.errors.length > 0;
            const plot = findPlot(plots, field.state.value);
            const status = plot ? statusOf(plot.id) : undefined;
            return (
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor={`${id}-plot`} required>
                  {t("walkInForm.plot")}
                </FieldLabel>
                <Input
                  id={`${id}-plot`}
                  required
                  autoComplete="off"
                  inputMode="text"
                  className="max-w-40 tabular-nums"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${id}-plot-hint ${id}-plot-error` : `${id}-plot-hint`}
                />
                {plot && status ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-muted px-3 py-2.5">
                    <span className="font-semibold text-heading">
                      {t("walkInForm.plotChosen", { number: plot.number })}
                    </span>
                    <StatusBadge status={status} />
                    {plot.widthFt !== null && plot.depthFt !== null ? (
                      <span className="text-sm text-muted-foreground tabular-nums">
                        {tb("plotSize", { width: plot.widthFt, depth: plot.depthFt })}
                      </span>
                    ) : null}
                    <AreaText sqFt={plot.areaSqft} className="text-sm text-muted-foreground" />
                  </div>
                ) : null}
                <FieldDescription id={`${id}-plot-hint`}>{t("walkInForm.plotHint")}</FieldDescription>
                <FieldError id={`${id}-plot-error`} errors={field.state.meta.errors} />
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="mobile">
          {(field) => {
            const invalid = field.state.meta.errors.length > 0;
            return (
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor={`${id}-mobile`} required>
                  {t("walkInForm.mobile")}
                </FieldLabel>
                <PhoneInput
                  id={`${id}-mobile`}
                  required
                  value={field.state.value}
                  onValueChange={(digits) => {
                    field.handleChange(digits);
                    setMobile(digits);
                  }}
                  onBlur={field.handleBlur}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${id}-mobile-hint ${id}-mobile-error` : `${id}-mobile-hint`}
                />
                <FieldDescription id={`${id}-mobile-hint`}>{t("walkInForm.mobileHint")}</FieldDescription>
                <FieldError id={`${id}-mobile-error`} errors={field.state.meta.errors} />
              </Field>
            );
          }}
        </form.Field>

        {isValidMobile(mobile) && lookup.isFetching && !known ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("walkInForm.lookingUp")}
          </p>
        ) : null}

        {known ? (
          <div
            role="status"
            className="flex items-start gap-3 rounded-lg border border-success/30 bg-success-surface px-3.5 py-3"
          >
            <UserRoundCheckIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success-text" />
            <div className="flex flex-col gap-0.5">
              <p className="text-sm font-semibold text-success-text">{t("walkInForm.known")}</p>
              <p className="text-lg font-semibold text-heading">{known.name}</p>
              <p className="text-sm text-success-text">{t("walkInForm.knownHint")}</p>
              {buyerRefunds.map((row) => (
                <p key={row.tokenPaymentId} className="text-sm font-semibold text-heading tabular-nums">
                  {t("walkInForm.refundDue", { amount: formatMoney(row.amountPaise), plot: row.plot.number })}
                </p>
              ))}
            </div>
          </div>
        ) : (
          <form.Field name="name">
            {(field) => {
              const invalid = field.state.meta.errors.length > 0;
              return (
                <Field data-invalid={invalid || undefined}>
                  <FieldLabel htmlFor={`${id}-name`} required>
                    {t("walkInForm.name")}
                  </FieldLabel>
                  <Input
                    id={`${id}-name`}
                    required
                    autoComplete="off"
                    maxLength={120}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? `${id}-name-error` : undefined}
                  />
                  <FieldError id={`${id}-name-error`} errors={field.state.meta.errors} />
                </Field>
              );
            }}
          </form.Field>
        )}

        <form.Field name="address">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={`${id}-address`}>{t("walkInForm.address")}</FieldLabel>
              <Textarea
                id={`${id}-address`}
                autoComplete="off"
                maxLength={500}
                className="min-h-16"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-describedby={`${id}-address-hint`}
              />
              <FieldDescription id={`${id}-address-hint`}>{t("walkInForm.optionalHint")}</FieldDescription>
            </Field>
          )}
        </form.Field>

        <form.Field name="email">
          {(field) => {
            const invalid = field.state.meta.errors.length > 0;
            return (
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor={`${id}-email`}>{t("walkInForm.email")}</FieldLabel>
                <Input
                  id={`${id}-email`}
                  type="email"
                  inputMode="email"
                  autoComplete="off"
                  maxLength={254}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${id}-email-hint ${id}-email-error` : `${id}-email-hint`}
                />
                <FieldDescription id={`${id}-email-hint`}>{t("walkInForm.optionalHint")}</FieldDescription>
                <FieldError id={`${id}-email-error`} errors={field.state.meta.errors} />
              </Field>
            );
          }}
        </form.Field>
        <BrokerField brokers={brokers} value={brokerId} onChange={setChosenBroker} />
      </FieldGroup>

      <div className="flex flex-col gap-3 border-t pt-4 md:flex-row-reverse md:justify-start">
        <Button
          type="submit"
          variant="claim"
          size="lg"
          disabled={hold.isPending}
          onClick={() => {
            intent.current = "book";
          }}
        >
          {t("walkInForm.bookNow")}
        </Button>
        {tokenPaise !== null ? (
          <Button
            type="submit"
            variant="outline"
            size="lg"
            loading={holdingWithToken}
            disabled={hold.isPending}
            onClick={() => {
              intent.current = "token";
            }}
          >
            {holdingWithToken ? (
              t("walkInForm.holdingWithToken")
            ) : (
              <>
                <HandCoinsIcon data-icon="inline-start" aria-hidden="true" />
                {t("walkInForm.holdWithToken", { amount: formatMoney(tokenPaise) })}
              </>
            )}
          </Button>
        ) : null}
        <Button
          type="submit"
          variant="outline"
          size="lg"
          loading={hold.isPending && !holdingWithToken}
          disabled={hold.isPending}
          onClick={() => {
            intent.current = "hold";
          }}
        >
          {hold.isPending && !holdingWithToken ? (
            t("walkInForm.holding")
          ) : (
            <>
              <HandIcon data-icon="inline-start" aria-hidden="true" />
              {t("walkInForm.hold")}
            </>
          )}
        </Button>
        <Button type="button" variant="ghost" size="lg" className="md:mr-auto" onClick={onCancel}>
          {t("walkInForm.cancel")}
        </Button>
      </div>
    </form>
  );
}
