"use client";

import { NOTE_MAX_LENGTH } from "@site-saathi/api/modules/bookings/rules";
import type { BuyerFields } from "@site-saathi/api/modules/bookings/schema";
import { planSchedule, plotPriceOf, type ScheduleResult } from "@site-saathi/api/modules/payments/schedule";
import { DISCOUNT_REASON_MAX_LENGTH } from "@site-saathi/api/modules/prices/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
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
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useForm, useStore } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  ClockAlertIcon,
  PrinterIcon,
  ReceiptIndianRupeeIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import z from "zod";

import { AmountDisplay } from "@/components/domain/amount-display";
import { LiveAlert } from "@/components/domain/live-alert";
import { MoneyText } from "@/components/domain/money-text";
import { PlanSummary } from "@/components/domain/plan-summary";
import { PriceBreakup } from "@/components/domain/price-breakup";
import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { PLAN_NOT_APPLICABLE_KEYS } from "@/i18n/schedule-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { useTRPC } from "@/utils/trpc";

export type BookResult = inferRouterOutputs<AppRouter>["bookings"]["create"];
export type Booked = Extract<BookResult, { outcome: "booked" }>;
type QuoteResult = inferRouterOutputs<AppRouter>["prices"]["quote"];
type Priced = Extract<QuoteResult, { outcome: "priced" }>;
type CounterPlans = inferRouterOutputs<AppRouter>["paymentPlans"]["forCounter"];
type CounterPlan = CounterPlans["plans"][number];

export type CashSource = { kind: "hold"; holdId: string } | { kind: "direct"; plotId: string; buyer: BuyerFields };

type Values = {
  amountPaise: bigint | null;
  discountPaise: bigint | null;
  reason: string;
  note: string;
  /** Null until staff pick one: the site default stands (spec 0011, AC-4). */
  planId: string | null;
};

/** An empty Discount, or zero, is no discount (spec 0010, AC-13). */
const discountOf = (values: Pick<Values, "discountPaise">) =>
  values.discountPaise !== null && values.discountPaise > 0n ? values.discountPaise : 0n;

type CashEntryProps = {
  siteId: string;
  plot: { id: string; number: string };
  /** The buyer the hold is for, or the walk in buyer: a Book now after a hold ends reuses them. */
  buyer: { name: string; mobile: string };
  source: CashSource;
  /** The plot's live status, to offer Book now when a hold ended while staff were typing (AC-18). */
  plotStatus: PlotStatus | undefined;
  /** `booking.discount` holders (builder admins) get Discount and Reason; the server checks it again (spec 0010, AC-14). */
  canDiscount: boolean;
  /** Spec 0015, AC-11: the broker staff chose to credit, where the hold names none. */
  brokerId?: string | null;
  onBooked: (result: Booked) => void;
};

/**
 * The counter's cash entry (spec 0005, AC-5 to AC-7, AC-18; spec 0010, AC-13, AC-14; spec 0011, AC-4): the
 * price the server computes for the hold or the plot, a builder admin's discount with its reason, the payment
 * plan with its payable and schedule, the booking amount, and a note, booked in one call. Staff never type a total. One `clientRef` is made when the
 * entry opens and kept across every retry until a booking succeeds, so a resend never books twice.
 * Remount it for a new entry. Spec 0016, AC-10: the buyer's tokens on the site are listed before Book and apply ahead
 * of the cash, so the cash is at most the total and the payable less them.
 */
export function CashEntry({
  siteId,
  plot,
  buyer,
  source: initialSource,
  plotStatus,
  canDiscount,
  brokerId = null,
  onBooked,
}: CashEntryProps) {
  const t = useTranslations("counter");
  const tb = useTranslations("booking");
  const tAllocations = useTranslations("allocations");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [clientRef] = useState(() => crypto.randomUUID());
  const [source, setSource] = useState<CashSource>(initialSource);
  const [ended, setEnded] = useState(false);
  const [lost, setLost] = useState<Extract<BookResult, { outcome: "just_taken" | "not_available" }> | null>(null);
  const [swap, setSwap] = useState<{ heldPlotNumber: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [priceChanged, setPriceChanged] = useState<{ pricePaise: bigint; version: number } | null>(null);
  const [tokensChanged, setTokensChanged] = useState(false);
  const book = useMutation(trpc.bookings.create.mutationOptions());

  // The price comes from the server (spec 0010, AC-13); `prices.changed` refetches it (useLivePlots).
  const quote = useQuery(
    trpc.prices.quote.queryOptions({
      siteId,
      // Spec 0016, AC-10: a Book now buyer's mobile, so the quote lists the tokens they have on the site.
      source:
        source.kind === "hold"
          ? { kind: "hold", holdId: source.holdId }
          : { kind: "plot", plotId: source.plotId, buyerMobile: source.buyer.mobile },
    }),
  );
  const priced: Priced | null = quote.data?.outcome === "priced" ? quote.data : null;
  const tokenPaise = priced?.tokens.totalPaise ?? 0n;
  const shownPrice = priced?.listPricePaise ?? null;
  // A price that changes while the entry is open is said aloud once, politely (AC-13).
  const [lastPrice, setLastPrice] = useState(shownPrice);
  const [announcement, setAnnouncement] = useState("");
  if (shownPrice !== lastPrice) {
    setLastPrice(shownPrice);
    if (lastPrice !== null && shownPrice !== null)
      setAnnouncement(t("quote.changed", { price: formatMoney(shownPrice) }));
  }
  const refetchQuote = () => queryClient.invalidateQueries({ queryKey: trpc.prices.quote.pathKey() });

  // Spec 0011, AC-4: the site's live plans, its stages, and today, for the Plan picker and the preview.
  const tp = useTranslations("plans.counter");
  const plansKey = trpc.paymentPlans.forCounter.queryKey({ siteId });
  const plansQuery = useQuery(trpc.paymentPlans.forCounter.queryOptions({ siteId }));
  const plans: CounterPlans | undefined = plansQuery.data;
  const [planChanged, setPlanChanged] = useState<string | null>(null);
  const defaultPlan = plans?.plans.find((plan) => plan.isDefault) ?? null;
  /** The chosen plan, or the site default until staff pick one. */
  const planOf = (planId: string | null): CounterPlan | null =>
    plans?.plans.find((plan) => plan.id === (planId ?? defaultPlan?.id)) ?? null;
  const stageNames = new Map((plans?.stages ?? []).map((stage) => [stage.id, stage.name]));
  /** The schedule the server will write, from the same `planSchedule` (AC-3), over the total after any discount. */
  const scheduleFor = (planId: string | null, discountPaise: bigint): ScheduleResult | null => {
    const plan = planOf(planId);
    if (!plan || !priced || !plans) return null;
    return planSchedule({
      plan,
      stages: new Map(plans.stages.map((stage) => [stage.id, stage.reachedOn])),
      startsOn: plans.today,
      plotPricePaise: plotPriceOf(priced.lines),
      totalPaise: priced.listPricePaise - discountPaise,
    });
  };
  const noPlans = plans !== undefined && plans.plans.length === 0;

  const send = (values: Values, overrides: { source?: CashSource; releaseOtherHold?: boolean } = {}) => {
    const plan = planOf(values.planId);
    if (values.amountPaise === null || !priced || !plan) return;
    const using = overrides.source ?? source;
    const discountPaise = canDiscount ? discountOf(values) : 0n;
    setFailure(null);
    setLost(null);
    setPriceChanged(null);
    setPlanChanged(null);
    setTokensChanged(false);
    book.mutate(
      {
        siteId,
        clientRef,
        source: using,
        // AC-14: the price this screen showed; a different price now comes back as `price_changed`.
        expectedListPricePaise: priced.listPricePaise,
        // No discount sends none (AC-13).
        discount: discountPaise > 0n ? { amountPaise: discountPaise, reason: values.reason.trim() } : undefined,
        // Spec 0011, AC-4: the plan and the version this screen showed; another version is `plan_changed`.
        plan: { planId: plan.id, expectedVersion: plan.version },
        amountPaise: values.amountPaise,
        note: values.note.trim() || undefined,
        releaseOtherHold: overrides.releaseOtherHold,
        brokerId: brokerId ?? undefined,
        // Spec 0016, AC-10: the tokens this screen listed; another set now is `tokens_changed`.
        expectedTokenPaymentIds: priced.tokens.items.map((token) => token.paymentId),
      },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "booked":
              onBooked(result);
              return;
            case "hold_not_active":
              setEnded(true);
              return;
            case "buyer_has_hold":
              setSwap({ heldPlotNumber: result.heldPlotNumber });
              return;
            case "just_taken":
            case "not_available":
              setLost(result);
              return;
            // The typed amounts stay; staff confirm the new price with the buyer and book again.
            case "price_changed":
              setPriceChanged({ pricePaise: result.quote.listPricePaise, version: result.quote.version });
              void refetchQuote();
              return;
            case "no_price_list":
              setFailure(t("quote.noPriceList"));
              void refetchQuote();
              return;
            case "not_priced":
              setFailure(t("quote.notPriced", { number: result.plotNumber }));
              void refetchQuote();
              return;
            case "amount_above_total":
              setFailure(t("cash.errors.amountTooHigh"));
              return;
            case "discount_too_large":
              setFailure(t("discount.errors.tooLarge", { price: formatMoney(result.listPricePaise) }));
              return;
            // Spec 0011, AC-4. Archived or not this site's: pick again from a fresh list.
            case "plan_not_available":
              setFailure(tp("notAvailable"));
              form.setFieldValue("planId", null);
              void plansQuery.refetch();
              return;
            // The returned plan replaces the old one, so the preview refreshes; the typed amounts stay.
            case "plan_changed":
              setPlanChanged(result.plan.name);
              queryClient.setQueryData(plansKey, (old) =>
                old
                  ? { ...old, plans: old.plans.map((plan) => (plan.id === result.plan.id ? result.plan : plan)) }
                  : old,
              );
              return;
            case "plan_not_applicable":
              setFailure(tp(PLAN_NOT_APPLICABLE_KEYS[result.reason]));
              return;
            case "amount_above_payable":
              setFailure(tp("amountAbovePayable", { payable: formatMoney(result.payablePaise) }));
              return;
            // Spec 0015, AC-11: the broker lost the plot meanwhile, or the hold already credits another.
            case "broker_not_on_plot":
              setFailure(tAllocations("counter.brokerNotOnPlot"));
              void queryClient.invalidateQueries({ queryKey: trpc.allocations.pathKey() });
              return;
            case "broker_locked":
              setFailure(tAllocations("counter.brokerLocked"));
              return;
            // Spec 0016, AC-10: a token was refunded, applied elsewhere, or became due since the quote. The fresh quote
            // lists the tokens that apply now; the typed amounts stay for staff to check and book again.
            case "tokens_changed":
              setTokensChanged(true);
              void refetchQuote();
          }
        },
        onError: (error) => {
          const reason = bookingErrorOf(error);
          if (reason) {
            setFailure(tb(BOOKING_ERROR_MESSAGE_KEYS[reason]));
            return;
          }
          // The typed amounts and the clientRef stay, so Retry is the same entry.
          toast.error(tb("errors.failed"), {
            action: { label: tb("errors.retry"), onClick: () => send(values, overrides) },
          });
        },
      },
    );
  };

  const schema = z
    .object({
      amountPaise: z.custom<bigint | null>(
        (value) => typeof value === "bigint" && value > 0n,
        t("cash.errors.amountRequired"),
      ),
      discountPaise: z.custom<bigint | null>((value) => value === null || typeof value === "bigint"),
      reason: z.string().max(DISCOUNT_REASON_MAX_LENGTH),
      note: z.string().max(NOTE_MAX_LENGTH),
      planId: z.string().nullable(),
    })
    .superRefine((values, issues) => {
      // AC-13: the discount is whole rupees and below the list price, and it needs a reason.
      let discountPaise = canDiscount ? discountOf(values) : 0n;
      if (discountPaise > 0n) {
        if (discountPaise % 100n !== 0n) {
          issues.addIssue({ code: "custom", path: ["discountPaise"], message: t("discount.errors.wholeRupees") });
          discountPaise = 0n;
        } else if (priced && discountPaise >= priced.listPricePaise) {
          issues.addIssue({
            code: "custom",
            path: ["discountPaise"],
            message: t("discount.errors.tooLarge", { price: formatMoney(priced.listPricePaise) }),
          });
          discountPaise = 0n;
        }
        if (values.reason.trim() === "") {
          issues.addIssue({ code: "custom", path: ["reason"], message: t("discount.errors.reasonRequired") });
        }
      }
      // Spec 0011, AC-4: a plan is chosen (the default counts), and it applies to this plot.
      const schedule = scheduleFor(values.planId, discountPaise);
      if (plans && plans.plans.length > 0 && !planOf(values.planId)) {
        issues.addIssue({ code: "custom", path: ["planId"], message: tp("required") });
      }
      // The booking amount is at most the total: the list price less a valid discount (AC-13), and at most the
      // plan's payable (spec 0011). A discount already refused above is not counted, so one mistake flags one field.
      // Spec 0016, AC-10: the tokens that apply count toward both.
      if (
        priced &&
        values.amountPaise !== null &&
        values.amountPaise + tokenPaise > priced.listPricePaise - discountPaise
      ) {
        issues.addIssue({
          code: "custom",
          path: ["amountPaise"],
          message:
            tokenPaise > 0n
              ? t("cash.errors.amountTooHighWithTokens", {
                  max: formatMoney(priced.listPricePaise - discountPaise - tokenPaise),
                })
              : t("cash.errors.amountTooHigh"),
        });
      } else if (
        schedule?.ok &&
        values.amountPaise !== null &&
        values.amountPaise + tokenPaise > schedule.payablePaise
      ) {
        issues.addIssue({
          code: "custom",
          path: ["amountPaise"],
          message:
            tokenPaise > 0n
              ? t("cash.errors.amountAbovePayableWithTokens", { max: formatMoney(schedule.payablePaise - tokenPaise) })
              : tp("amountAbovePayable", { payable: formatMoney(schedule.payablePaise) }),
        });
      }
    });

  const form = useForm({
    defaultValues: { amountPaise: null, discountPaise: null, reason: "", note: "", planId: null } as Values,
    validators: { onSubmit: schema },
    onSubmit: ({ value }) => send(value),
  });
  const discountTyped = useStore(form.store, (state) => discountOf(state.values));
  const totalPaise = priced ? priced.listPricePaise - (canDiscount ? discountTyped : 0n) : null;
  const planIdTyped = useStore(form.store, (state) => state.values.planId);
  const schedule = scheduleFor(planIdTyped, canDiscount ? discountTyped : 0n);
  /** A plan's name in the picker, marked when it is the site default. */
  const planLabel = (planId: string | null) => {
    const plan = planOf(planId);
    if (!plan) return tp("choose");
    return plan.isDefault ? tp("default", { name: plan.name }) : plan.name;
  };

  /** After a hold ended, book the same plot for the same buyer directly, with what was typed. */
  const bookNowForSameBuyer = () => {
    const direct: CashSource = { kind: "direct", plotId: plot.id, buyer: { mobile: buyer.mobile, name: buyer.name } };
    setSource(direct);
    setEnded(false);
    send(form.state.values, { source: direct });
  };

  const unpricedReason =
    quote.data?.outcome === "no_price_list"
      ? t("quote.noPriceList")
      : quote.data?.outcome === "not_priced"
        ? quote.data.reason === "status_not_priced"
          ? t("quote.notForSale", { number: plot.number })
          : t("quote.notPriced", { number: plot.number })
        : null;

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
      <h3 id={`${id}-title`} className="text-base font-semibold text-heading">
        {t("cash.title")}
      </h3>

      <form.Subscribe selector={(state) => state.values.amountPaise}>
        {(amount) => (
          <AmountDisplay
            paise={amount ?? 0n}
            caption={t("cash.amountCaption")}
            className="rounded-xl bg-muted px-4 py-5"
          />
        )}
      </form.Subscribe>

      {ended ? (
        <Alert variant="warning" role="alert">
          <ClockAlertIcon aria-hidden="true" />
          <AlertTitle>{t("holdEnded.title")}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("holdEnded.detail", { number: plot.number, name: buyer.name })}
            {plotStatus === "available" ? (
              <Button type="button" variant="claim" onClick={bookNowForSameBuyer}>
                {t("holdEnded.bookNow")}
              </Button>
            ) : (
              <span className="font-semibold">{t("holdEnded.notAvailable", { number: plot.number })}</span>
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {lost ? <LiveAlert announce reason={lost.outcome} plotNumber={lost.plotNumber} /> : null}
      {priceChanged ? (
        <Alert variant="warning" role="alert">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>{t("quote.priceChangedTitle")}</AlertTitle>
          <AlertDescription>
            {t("quote.priceChanged", {
              number: plot.number,
              price: formatMoney(priceChanged.pricePaise),
              version: priceChanged.version,
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      {planChanged ? (
        <Alert variant="warning" role="alert">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>{tp("changedTitle")}</AlertTitle>
          <AlertDescription>{tp("changed", { name: planChanged })}</AlertDescription>
        </Alert>
      ) : null}
      {tokensChanged ? (
        <Alert variant="warning" role="alert">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>{t("cash.tokensChangedTitle")}</AlertTitle>
          <AlertDescription>{t("cash.tokensChanged")}</AlertDescription>
        </Alert>
      ) : null}
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <QuoteBlock
        id={`${id}-quote`}
        quote={quote.data}
        isPending={quote.isPending}
        isError={quote.isError}
        unpricedReason={unpricedReason}
        // With a discount to come, the quote is the list price; the total follows the discount.
        totalLabel={canDiscount ? t("quote.listPrice") : t("quote.total")}
        onRetry={() => void quote.refetch()}
      />

      <FieldGroup>
        {canDiscount && priced ? (
          <>
            <form.Field name="discountPaise">
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel htmlFor={`${id}-discount`}>{t("discount.amount")}</FieldLabel>
                    <MoneyInput
                      id={`${id}-discount`}
                      value={field.state.value}
                      onValueChange={field.handleChange}
                      onBlur={field.handleBlur}
                      aria-invalid={invalid || undefined}
                      aria-describedby={invalid ? `${id}-discount-hint ${id}-discount-error` : `${id}-discount-hint`}
                    />
                    <FieldDescription id={`${id}-discount-hint`}>{t("discount.amountHint")}</FieldDescription>
                    <FieldError id={`${id}-discount-error`} errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="reason">
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                const required = discountTyped > 0n;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel htmlFor={`${id}-reason`} required={required}>
                      {t("discount.reason")}
                    </FieldLabel>
                    <Input
                      id={`${id}-reason`}
                      maxLength={DISCOUNT_REASON_MAX_LENGTH}
                      required={required}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={invalid || undefined}
                      aria-describedby={invalid ? `${id}-reason-hint ${id}-reason-error` : `${id}-reason-hint`}
                    />
                    <FieldDescription id={`${id}-reason-hint`}>{t("discount.reasonHint")}</FieldDescription>
                    <FieldError id={`${id}-reason-error`} errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            {totalPaise !== null ? (
              <dl className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl bg-muted px-4 py-3.5">
                <dt className="text-base font-semibold text-heading">{t("discount.total")}</dt>
                <dd>
                  <MoneyText paise={totalPaise} className="text-2xl font-bold text-heading" />
                </dd>
              </dl>
            ) : null}
          </>
        ) : null}

        {plansQuery.isPending ? (
          <div aria-busy="true">
            <span className="sr-only" role="status">
              {tp("loading")}
            </span>
            <Skeleton className="h-16 rounded-xl" />
          </div>
        ) : plansQuery.isError ? (
          <Alert variant="destructive" role="alert">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center gap-3">
              {tp("failed")}
              <Button type="button" variant="outline" size="sm" onClick={() => void plansQuery.refetch()}>
                {tp("retry")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : noPlans ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription id={`${id}-no-plan`}>{tp("noPlans")}</AlertDescription>
          </Alert>
        ) : (
          <form.Field name="planId">
            {(field) => {
              const invalid = field.state.meta.errors.length > 0;
              return (
                <Field data-invalid={invalid || undefined}>
                  <FieldLabel id={`${id}-plan-label`} htmlFor={`${id}-plan`} required>
                    {tp("plan")}
                  </FieldLabel>
                  <Select
                    value={planOf(field.state.value)?.id ?? null}
                    onValueChange={(value) => field.handleChange((value as string | null) ?? null)}
                  >
                    <SelectTrigger
                      id={`${id}-plan`}
                      aria-labelledby={`${id}-plan-label`}
                      aria-invalid={invalid || undefined}
                      aria-describedby={invalid ? `${id}-plan-hint ${id}-plan-error` : `${id}-plan-hint`}
                      className="w-full"
                    >
                      <SelectValue>{planLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {plans?.plans.map((plan) => (
                        <SelectItem key={plan.id} value={plan.id}>
                          {planLabel(plan.id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription id={`${id}-plan-hint`}>{tp("planHint")}</FieldDescription>
                  <FieldError id={`${id}-plan-error`} errors={field.state.meta.errors} />
                </Field>
              );
            }}
          </form.Field>
        )}

        {schedule ? (
          schedule.ok ? (
            <div className="flex flex-col gap-4 rounded-xl border border-border p-4">
              <dl className="flex flex-col gap-1.5">
                {schedule.discountPaise > 0n ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <dt className="text-muted-foreground">{tp("planDiscount")}</dt>
                    <dd>
                      <MoneyText paise={-schedule.discountPaise} className="text-heading" />
                    </dd>
                  </div>
                ) : null}
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <dt className="text-base font-semibold text-heading">{tp("payable")}</dt>
                  <dd>
                    <MoneyText paise={schedule.payablePaise} className="text-2xl font-bold text-heading" />
                  </dd>
                </div>
              </dl>
              <PlanSummary rows={schedule.rows} stageNames={stageNames} />
            </div>
          ) : (
            <Alert variant="warning">
              <TriangleAlertIcon aria-hidden="true" />
              <AlertDescription>{tp(PLAN_NOT_APPLICABLE_KEYS[schedule.reason])}</AlertDescription>
            </Alert>
          )
        ) : null}

        {priced && priced.tokens.items.length > 0 ? (
          // Spec 0016, AC-10: each token that applies ahead of the cash, oldest first.
          <ul
            aria-label={t("cash.tokensLabel")}
            className="flex flex-col gap-1.5 rounded-xl bg-success-surface px-4 py-3"
          >
            {priced.tokens.items.map((token) => (
              <li key={token.paymentId} className="flex items-start gap-2 text-base text-success-text">
                <ReceiptIndianRupeeIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
                <span className="tabular-nums">
                  {t("cash.tokenReceived", {
                    amount: formatMoney(token.amountPaise),
                    receipt: token.receiptNumber,
                  })}
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        <form.Field name="amountPaise">
          {(field) => {
            const invalid = field.state.meta.errors.length > 0;
            return (
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor={`${id}-amount`} required>
                  {t("cash.amount")}
                </FieldLabel>
                <MoneyInput
                  id={`${id}-amount`}
                  required
                  value={field.state.value}
                  onValueChange={field.handleChange}
                  onBlur={field.handleBlur}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${id}-amount-hint ${id}-amount-error` : `${id}-amount-hint`}
                />
                <FieldDescription id={`${id}-amount-hint`}>{t("cash.amountHint")}</FieldDescription>
                <FieldError id={`${id}-amount-error`} errors={field.state.meta.errors} />
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="note">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={`${id}-note`}>{t("cash.note")}</FieldLabel>
              <Textarea
                id={`${id}-note`}
                maxLength={NOTE_MAX_LENGTH}
                className="min-h-16"
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-describedby={`${id}-note-hint`}
              />
              <FieldDescription id={`${id}-note-hint`}>{t("cash.noteHint")}</FieldDescription>
            </Field>
          )}
        </form.Field>
      </FieldGroup>

      <Button
        type="submit"
        size="lg"
        loading={book.isPending}
        disabled={!priced || noPlans}
        aria-describedby={!priced && unpricedReason ? `${id}-quote-reason` : noPlans ? `${id}-no-plan` : undefined}
      >
        {book.isPending ? (
          t("cash.booking")
        ) : (
          <>
            <PrinterIcon data-icon="inline-start" aria-hidden="true" />
            {t("cash.book")}
          </>
        )}
      </Button>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <Dialog open={swap !== null} onOpenChange={(open) => (open ? null : setSwap(null))}>
        <DialogContent closeLabel={tb("panel.close")}>
          {swap ? (
            <>
              <DialogHeader>
                <DialogTitle>{t("swap.title", { held: swap.heldPlotNumber, plot: plot.number })}</DialogTitle>
                <DialogDescription>
                  {t("swap.detail", { held: swap.heldPlotNumber, plot: plot.number })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setSwap(null)}>
                  {t("swap.cancel", { held: swap.heldPlotNumber })}
                </Button>
                <Button
                  type="button"
                  loading={book.isPending}
                  onClick={() => {
                    setSwap(null);
                    send(form.state.values, { releaseOtherHold: true });
                  }}
                >
                  {t("swap.confirm")}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </form>
  );
}

/**
 * The price booking would charge (spec 0010, AC-13): the total, the price list version, and the
 * breakup behind a toggle. With no price, the reason in words, which Book points to.
 */
function QuoteBlock({
  id,
  quote,
  isPending,
  isError,
  unpricedReason,
  totalLabel,
  onRetry,
}: {
  id: string;
  quote: QuoteResult | undefined;
  isPending: boolean;
  isError: boolean;
  unpricedReason: string | null;
  /** `Total price`, or `List price` when a discount may follow. */
  totalLabel: string;
  onRetry: () => void;
}) {
  const t = useTranslations("counter");
  const [open, setOpen] = useState(false);

  if (isPending) {
    return (
      <div aria-busy="true">
        <span className="sr-only" role="status">
          {t("quote.loading")}
        </span>
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }
  if (isError || !quote) {
    return (
      <Alert variant="destructive" role="alert">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {t("quote.failed")}
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t("quote.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (quote.outcome !== "priced") {
    return (
      <Alert variant="warning">
        <TriangleAlertIcon aria-hidden="true" />
        <AlertDescription id={`${id}-reason`}>{unpricedReason}</AlertDescription>
      </Alert>
    );
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h4 id={`${id}-title`} className="text-base font-semibold text-heading">
          {totalLabel}
        </h4>
        <MoneyText paise={quote.listPricePaise} className="text-2xl font-bold text-heading" />
      </div>
      <p className="text-sm text-muted-foreground">{t("quote.version", { version: quote.version })}</p>
      <Button
        type="button"
        variant="ghost"
        className="self-start"
        aria-expanded={open}
        aria-controls={`${id}-breakup`}
        onClick={() => setOpen((shown) => !shown)}
      >
        <ChevronDownIcon
          data-icon="inline-start"
          aria-hidden="true"
          className={open ? "rotate-180 transition-transform" : "transition-transform"}
        />
        {open ? t("quote.hideBreakup") : t("quote.showBreakup")}
      </Button>
      <div id={`${id}-breakup`} hidden={!open}>
        <PriceBreakup lines={quote.lines} totalPaise={quote.listPricePaise} totalLabel={t("quote.listPrice")} />
      </div>
    </section>
  );
}
