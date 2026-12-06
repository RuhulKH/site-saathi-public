"use client";

import {
  latestCustomDateOf,
  partitionRows,
  rescheduleOf,
  type Reschedule,
  type RescheduleRefusal,
} from "@site-saathi/api/modules/payments/reschedule";
import { MAX_CUSTOM_ROWS, REASON_MAX, ROW_LABEL_MAX } from "@site-saathi/api/modules/payments/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { DateInput } from "@site-saathi/ui/components/date-input";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { MoneyText } from "@/components/domain/money-text";
import { usePlanSummary } from "@/components/domain/plan-line";
import { PlanSummary } from "@/components/domain/plan-summary";
import { useRowName } from "@/components/domain/schedule-names";
import { BOOKING_STATUS_KEYS, PLAN_NOT_APPLICABLE_KEYS } from "@/i18n/schedule-keys";
import { useTRPC } from "@/utils/trpc";

import {
  checkCustomRows,
  customField,
  customFieldOrder,
  newCustomRow,
  prefillRows,
  type CustomProblem,
  type CustomRowField,
  type CustomRowState,
  type ListProblem,
} from "./custom-rows";

type BookingDetail = inferRouterOutputs<AppRouter>["bookings"]["detail"];
type CounterPlans = inferRouterOutputs<AppRouter>["paymentPlans"]["forCounter"];
type ScheduleLine = BookingDetail["rows"][number];
type ChangeResult = inferRouterOutputs<AppRouter>["bookings"]["changePlan"];

/** The choice value of Custom for this booking; every other value is a site plan's id. */
const CUSTOM = "custom";

const describedBy = (...ids: (string | null | false)[]) => ids.filter(Boolean).join(" ") || undefined;

/**
 * Focuses a field by id. A `DateInput` shows its native input only to touch devices and its calendar button
 * (`<id>-calendar`) to a mouse, by CSS, so a date field takes focus on whichever of the two is showing.
 */
function focusField(id: string) {
  const field = document.getElementById(id);
  const showing = !field || typeof field.checkVisibility !== "function" || field.checkVisibility();
  (showing ? field : document.getElementById(`${id}-calendar`))?.focus();
}

/**
 * Change plan on the booking page (spec 0011, AC-8 to AC-10), for builder admins: choose another live site plan or
 * Custom for this booking, see what happens to every row before confirming, give a reason, and confirm. On a booking
 * from before plans it is Set a plan. The preview runs the same `rescheduleOf` the server writes with; server
 * refusals show inline and keep what was typed.
 */
export function ChangePlanSheet({
  siteId,
  detail,
  open,
  onOpenChange,
}: {
  siteId: string;
  detail: BookingDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("schedule.changePlan");
  const first = detail.plan === null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent closeLabel={t("close")} className="md:max-w-xl">
        <SheetHeader>
          <SheetTitle>{first ? t("titleFirst") : t("title")}</SheetTitle>
          <SheetDescription>{first ? t("descriptionFirst") : t("description")}</SheetDescription>
        </SheetHeader>
        <ChangePlanBody siteId={siteId} detail={detail} onDone={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  );
}

function ChangePlanBody({ siteId, detail, onDone }: { siteId: string; detail: BookingDetail; onDone: () => void }) {
  const t = useTranslations("schedule.changePlan");
  const trpc = useTRPC();
  const plans = useQuery(trpc.paymentPlans.forCounter.queryOptions({ siteId }));

  if (plans.isPending) {
    return (
      <SheetBody className="pb-6">
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </SheetBody>
    );
  }
  if (plans.isError) {
    return (
      <SheetBody className="pb-6">
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("failed")}
            <Button variant="outline" onClick={() => void plans.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </SheetBody>
    );
  }
  return <ChangePlanForm siteId={siteId} detail={detail} counter={plans.data} onDone={onDone} />;
}

/** A custom row problem in words, from `schedule.changePlan.custom.problems`. */
function useProblemText(): (problem: CustomProblem | undefined) => string | null {
  const t = useTranslations("schedule.changePlan.custom.problems");
  return (problem) => {
    if (!problem) return null;
    switch (problem.kind) {
      case "required":
        return t("required");
      case "too_long":
        return t("tooLong", { max: problem.max });
      case "date_range":
        return t("dateRange", { from: formatDate(problem.from), to: formatDate(problem.to) });
      case "amount_min":
        return t("amountMin");
      case "whole_rupees":
        return t("wholeRupees");
    }
  };
}

function useListProblemText(): (problem: ListProblem | null) => string | null {
  const t = useTranslations("schedule.changePlan.custom.problems");
  return (problem) => {
    if (!problem) return null;
    switch (problem.kind) {
      case "rows_required":
        return t("rowsRequired");
      case "too_many":
        return t("tooMany", { max: problem.max });
      case "not_adding_up":
        return problem.totalPaise < problem.leftPaise
          ? t("short", { amount: formatMoney(problem.leftPaise - problem.totalPaise) })
          : t("over", { amount: formatMoney(problem.totalPaise - problem.leftPaise) });
    }
  };
}

function ChangePlanForm({
  siteId,
  detail,
  counter,
  onDone,
}: {
  siteId: string;
  detail: BookingDetail;
  counter: CounterPlans;
  onDone: () => void;
}) {
  const t = useTranslations("schedule.changePlan");
  const tc = useTranslations("plans.counter");
  const tb = useTranslations("schedule.booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const rowName = useRowName();
  const summaryOf = usePlanSummary();
  const problemText = useProblemText();
  const listProblemText = useListProblemText();
  const id = useId();
  const [choice, setChoice] = useState<string | null>(null);
  /** Made from the unpaid rows the first time Custom is chosen, then kept while the admin switches back and forth. */
  const [customRows, setCustomRows] = useState<CustomRowState[] | null>(null);
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const change = useMutation(trpc.bookings.changePlan.mutationOptions());

  // AC-19: after a row is added or removed, focus moves to a sensible control, set here by the handler.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(target)?.focus();
  });

  const idOf = (field: string) => `${id}-${field.replaceAll(":", "-")}`;
  const first = detail.plan === null;
  const liveRows = detail.rows.filter((row) => row.status !== "superseded");
  // Only a booking with no plan yet holds cash applied to no row; its page shows that as paid (AC-10).
  const unappliedPaise = first ? detail.totals.paidPaise : 0n;
  const rows = partitionRows(liveRows);
  // Typed rows keep the current plan's discount, so they split the payable less the money on rows that stay.
  const customLeftPaise = detail.totals.payablePaise - rows.keptPaise;
  const sitePlan =
    choice !== null && choice !== CUSTOM ? (counter.plans.find((plan) => plan.id === choice) ?? null) : null;
  const checkedRows =
    choice === CUSTOM && customRows
      ? checkCustomRows(customRows, { today: detail.today, leftPaise: customLeftPaise })
      : null;

  const booking = {
    liveRows,
    unappliedPaise,
    today: detail.today,
    plotPricePaise: detail.plotPricePaise,
    totalPaise: detail.salePrice.totalPaise,
  };
  let worked: Reschedule<ScheduleLine> | RescheduleRefusal | null = null;
  if (sitePlan) {
    worked = rescheduleOf({
      ...booking,
      plan: sitePlan,
      stages: new Map(counter.stages.map((stage) => [stage.id, stage.reachedOn])),
    });
  } else if (checkedRows?.rows) {
    worked = rescheduleOf({
      ...booking,
      plan: { type: "custom_booking", rows: checkedRows.rows, discountPaise: detail.plan?.discountPaise ?? 0n },
    });
  }

  const choiceProblem = submitted && choice === null;
  const reasonProblem = submitted && reason.trim() === "";
  const problemAt = (field: string) => (submitted ? problemText(checkedRows?.problems.get(field)) : null);
  const listProblem = submitted ? listProblemText(checkedRows?.listProblem ?? null) : null;

  const refreshBooking = () =>
    queryClient.invalidateQueries({
      queryKey: trpc.bookings.detail.queryKey({ siteId, bookingId: detail.booking.id }),
    });
  const refreshPlans = () =>
    queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.forCounter.queryKey({ siteId }) });

  const choose = (value: string) => {
    setFailure(null);
    setChoice(value);
    if (value === CUSTOM && customRows === null) {
      const unpaid = liveRows
        .filter((row) => row.leftPaise > 0n)
        .map((row) => ({ name: rowName(row), dueDate: row.dueDate, leftPaise: row.leftPaise }));
      setCustomRows(prefillRows(unpaid, customLeftPaise, () => crypto.randomUUID()));
    }
  };
  const changeRow = (key: string, patch: Partial<CustomRowState>) =>
    setCustomRows((current) => (current ?? []).map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const addRow = () => {
    // A new row starts with whatever is not yet given to a row.
    const unassigned = customLeftPaise - (checkedRows?.totalPaise ?? 0n);
    const row = newCustomRow(crypto.randomUUID(), unassigned > 0n ? unassigned : null);
    focusNext.current = idOf(customField(row.key, "label"));
    setCustomRows((current) => [...(current ?? []), row]);
  };
  const removeRow = (index: number) => {
    const current = customRows ?? [];
    const next = current[index + 1] ?? current[index - 1];
    focusNext.current = next ? idOf(customField(next.key, "label")) : idOf("rows");
    setCustomRows(current.filter((_, at) => at !== index));
  };

  const answered = (result: ChangeResult) => {
    switch (result.outcome) {
      case "changed":
        toast.success(result.completed ? t("completed") : first ? t("set") : t("changed"));
        void refreshBooking();
        onDone();
        return;
      case "booking_not_active":
        setFailure(t("outcome.booking_not_active", { status: tb(BOOKING_STATUS_KEYS[result.status]) }));
        void refreshBooking();
        return;
      case "schedule_changed":
        setFailure(t("outcome.schedule_changed"));
        void refreshBooking();
        return;
      case "plan_not_available":
        setFailure(t("outcome.plan_not_available"));
        setChoice(null);
        void refreshPlans();
        return;
      case "plan_changed":
        setFailure(t("outcome.plan_changed", { name: result.plan.name }));
        void refreshPlans();
        return;
      case "plan_not_applicable":
        setFailure(tc(PLAN_NOT_APPLICABLE_KEYS[result.reason]));
        return;
      case "paid_exceeds_new_total":
        setFailure(
          t("preview.paidExceeds", { paid: formatMoney(result.paidPaise), payable: formatMoney(result.payablePaise) }),
        );
        void refreshBooking();
        return;
      case "rows_do_not_add_up":
        setFailure(t("outcome.rows_do_not_add_up"));
        void refreshBooking();
        return;
      case "bad_dates":
        setFailure(
          t("outcome.bad_dates", {
            from: formatDate(result.today),
            to: formatDate(latestCustomDateOf(result.today)),
          }),
        );
        void refreshBooking();
    }
  };

  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    const firstChoiceId = idOf(`choice-${counter.plans[0]?.id ?? CUSTOM}`);
    if (choice === null) {
      document.getElementById(firstChoiceId)?.focus();
      return;
    }
    if (checkedRows && !checkedRows.rows) {
      const field = customFieldOrder(customRows ?? []).find((name) => checkedRows.problems.has(name));
      focusField(idOf(field ?? "rows"));
      return;
    }
    if (worked && !worked.ok) {
      document.getElementById(idOf("preview"))?.focus();
      return;
    }
    if (reason.trim() === "") {
      document.getElementById(idOf("reason"))?.focus();
      return;
    }
    const target = sitePlan
      ? { kind: "site_plan" as const, planId: sitePlan.id, expectedVersion: sitePlan.version }
      : { kind: "custom" as const, rows: checkedRows?.rows ?? [] };
    change.mutate(
      {
        siteId,
        bookingId: detail.booking.id,
        expectedPlanSeq: detail.plan?.seq ?? null,
        target,
        reason: reason.trim(),
      },
      {
        onSuccess: answered,
        // What was typed stays, so Retry sends the same change.
        onError: () => toast.error(t("failedSave"), { action: { label: t("retry"), onClick: submit } }),
      },
    );
  };

  return (
    <>
      <SheetBody className="pb-6">
        <form
          id={`${id}-form`}
          noValidate
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {failure ? (
            <Alert variant="destructive" role="alert">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          ) : null}

          <FieldSet>
            <FieldLegend id={`${id}-choice`}>{t("choice")}</FieldLegend>
            {counter.plans.length === 0 ? <p className="text-sm text-muted-foreground">{t("noPlans")}</p> : null}
            <RadioGroup
              aria-labelledby={`${id}-choice`}
              aria-describedby={choiceProblem ? `${id}-choice-error` : undefined}
              value={choice}
              onValueChange={(value) => choose(value as string)}
            >
              {counter.plans.map((plan) => (
                <Field key={plan.id} orientation="horizontal">
                  <RadioGroupItem
                    id={idOf(`choice-${plan.id}`)}
                    value={plan.id}
                    aria-describedby={`${idOf(`choice-${plan.id}`)}-hint`}
                  />
                  <div className="flex flex-col gap-0.5">
                    <FieldLabel htmlFor={idOf(`choice-${plan.id}`)}>{plan.name}</FieldLabel>
                    <FieldDescription id={`${idOf(`choice-${plan.id}`)}-hint`}>{summaryOf(plan)}</FieldDescription>
                  </div>
                </Field>
              ))}
              <Field orientation="horizontal">
                <RadioGroupItem
                  id={idOf(`choice-${CUSTOM}`)}
                  value={CUSTOM}
                  aria-describedby={`${idOf(`choice-${CUSTOM}`)}-hint`}
                />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor={idOf(`choice-${CUSTOM}`)}>{t("customOption")}</FieldLabel>
                  <FieldDescription id={`${idOf(`choice-${CUSTOM}`)}-hint`}>{t("customHint")}</FieldDescription>
                </div>
              </Field>
            </RadioGroup>
            {choiceProblem ? <FieldError id={`${id}-choice-error`}>{t("chooseRequired")}</FieldError> : null}
          </FieldSet>

          {choice === CUSTOM && customRows ? (
            <CustomRowsEditor
              rows={customRows}
              today={detail.today}
              leftPaise={customLeftPaise}
              totalPaise={checkedRows?.totalPaise ?? 0n}
              idOf={idOf}
              problemAt={problemAt}
              listProblem={listProblem}
              onChange={changeRow}
              onAdd={addRow}
              onRemove={removeRow}
            />
          ) : null}

          {choice !== null ? (
            <ChangePreview
              id={idOf("preview")}
              worked={worked}
              rows={rows}
              unappliedPaise={unappliedPaise}
              totalPaise={detail.salePrice.totalPaise}
              today={detail.today}
              stageNames={new Map(counter.stages.map((stage) => [stage.id, stage.name]))}
              showNewRows={sitePlan !== null}
            />
          ) : null}

          <Field data-invalid={reasonProblem || undefined}>
            <FieldLabel htmlFor={idOf("reason")} required>
              {t("reason")}
            </FieldLabel>
            <Textarea
              id={idOf("reason")}
              value={reason}
              maxLength={REASON_MAX}
              required
              className="min-h-16"
              onChange={(event) => setReason(event.target.value)}
              aria-invalid={reasonProblem || undefined}
              aria-describedby={describedBy(`${idOf("reason")}-hint`, reasonProblem && `${idOf("reason")}-error`)}
            />
            <FieldDescription id={`${idOf("reason")}-hint`}>{t("reasonHint")}</FieldDescription>
            {reasonProblem ? <FieldError id={`${idOf("reason")}-error`}>{t("reasonRequired")}</FieldError> : null}
          </Field>
        </form>
      </SheetBody>
      <SheetFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("cancel")}
        </Button>
        <Button type="submit" form={`${id}-form`} loading={change.isPending}>
          {change.isPending ? t("saving") : first ? t("confirmFirst") : t("confirm")}
        </Button>
      </SheetFooter>
    </>
  );
}

/**
 * What the change does (AC-8 to AC-10): the new payable and what is left to schedule, then each row's fate (paid
 * rows stay, a part paid row closes at what was paid, unpaid rows are replaced) and the new plan's rows. A plan that
 * cannot apply shows why instead.
 */
function ChangePreview({
  id,
  worked,
  rows,
  unappliedPaise,
  totalPaise,
  today,
  stageNames,
  showNewRows,
}: {
  id: string;
  today: string;
  /** Null while the custom rows still have problems: only the rows' fates show. */
  worked: Reschedule<ScheduleLine> | RescheduleRefusal | null;
  rows: Pick<Reschedule<ScheduleLine>, "kept" | "closed" | "superseded" | "keptPaise">;
  unappliedPaise: bigint;
  totalPaise: bigint;
  stageNames: ReadonlyMap<string, string>;
  showNewRows: boolean;
}) {
  const t = useTranslations("schedule.changePlan");
  const tc = useTranslations("plans.counter");
  const rowName = useRowName();

  let refusal: string | null = null;
  if (worked && !worked.ok) {
    switch (worked.reason) {
      case "plan_not_applicable":
        refusal = tc(PLAN_NOT_APPLICABLE_KEYS[worked.detail]);
        break;
      case "paid_exceeds_new_total":
        refusal = t("preview.paidExceeds", {
          paid: formatMoney(worked.paidPaise),
          payable: formatMoney(worked.payablePaise),
        });
        break;
      case "rows_do_not_add_up":
        refusal = t("outcome.rows_do_not_add_up");
        break;
      case "bad_dates":
        refusal = t("outcome.bad_dates", { from: formatDate(today), to: formatDate(latestCustomDateOf(today)) });
    }
  }
  const ok = worked?.ok ? worked : null;

  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-xl bg-muted/40 p-4 outline-none"
    >
      <h3 id={`${id}-title`} className="text-base font-semibold text-heading">
        {t("preview.title")}
      </h3>
      {refusal ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription>{refusal}</AlertDescription>
        </Alert>
      ) : null}
      {ok ? (
        <dl className="flex flex-col gap-1.5">
          <PreviewItem label={t("preview.total")} paise={totalPaise} />
          {ok.discountPaise > 0n ? <PreviewItem label={t("preview.discount")} paise={-ok.discountPaise} /> : null}
          <PreviewItem label={t("preview.payable")} paise={ok.payablePaise} strong />
          <PreviewItem label={t("preview.paid")} paise={ok.keptPaise + unappliedPaise} />
          <PreviewItem label={t("preview.left")} paise={ok.leftPaise} strong />
        </dl>
      ) : null}
      <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm text-heading">
        {rows.kept.length > 0 ? <li>{t("preview.kept", { count: rows.kept.length })}</li> : null}
        {rows.closed.map((row) => (
          <li key={row.id}>
            {t("preview.closed", {
              name: rowName(row),
              paid: formatMoney(row.paidPaise),
              amount: formatMoney(row.amountPaise),
            })}
          </li>
        ))}
        {rows.superseded.length > 0 ? <li>{t("preview.superseded", { count: rows.superseded.length })}</li> : null}
        {unappliedPaise > 0n ? <li>{t("preview.applied", { amount: formatMoney(unappliedPaise) })}</li> : null}
        {ok && ok.leftPaise === unappliedPaise ? <li>{t("preview.completes")}</li> : null}
      </ul>
      {ok && showNewRows && ok.newRows.length > 0 ? <PlanSummary rows={ok.newRows} stageNames={stageNames} /> : null}
    </section>
  );
}

function PreviewItem({ label, paise, strong = false }: { label: string; paise: bigint; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <dt className={strong ? "font-semibold text-heading" : "text-muted-foreground"}>{label}</dt>
      <dd>
        <MoneyText paise={paise} className={strong ? "font-semibold text-heading" : "text-heading"} />
      </dd>
    </div>
  );
}

/**
 * The rows of Custom for this booking (AC-9): each with a label, a due date from today to ten years ahead, and an
 * amount, added and removed by keyboard with focus kept sensibly (AC-19). The running total shows against what is
 * left.
 */
function CustomRowsEditor({
  rows,
  today,
  leftPaise,
  totalPaise,
  idOf,
  problemAt,
  listProblem,
  onChange,
  onAdd,
  onRemove,
}: {
  rows: readonly CustomRowState[];
  today: string;
  leftPaise: bigint;
  totalPaise: bigint;
  idOf: (field: string) => string;
  problemAt: (field: string) => string | null;
  listProblem: string | null;
  onChange: (key: string, patch: Partial<CustomRowState>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  const t = useTranslations("schedule.changePlan.custom");
  const title = `${idOf("rows")}-title`;
  return (
    <section aria-labelledby={title} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 id={title} className="text-base font-semibold text-heading">
          {t("title")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
          {t("empty")}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {rows.map((row, index) => (
            <CustomRowFields
              key={row.key}
              row={row}
              n={index + 1}
              today={today}
              idOf={(field) => idOf(customField(row.key, field))}
              problemOf={(field) => problemAt(customField(row.key, field))}
              onChange={(patch) => onChange(row.key, patch)}
              onRemove={() => onRemove(index)}
            />
          ))}
        </ol>
      )}
      <p className="text-sm font-semibold text-heading tabular-nums" aria-live="polite">
        {t("sum", { total: formatMoney(totalPaise), left: formatMoney(leftPaise) })}
      </p>
      {listProblem ? <FieldError id={`${idOf("rows")}-error`}>{listProblem}</FieldError> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          id={idOf("rows")}
          type="button"
          variant="outline"
          disabled={rows.length >= MAX_CUSTOM_ROWS}
          aria-describedby={listProblem ? `${idOf("rows")}-error` : undefined}
          onClick={onAdd}
        >
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {t("add")}
        </Button>
        {rows.length >= MAX_CUSTOM_ROWS ? <p className="text-sm text-muted-foreground">{t("limit")}</p> : null}
      </div>
    </section>
  );
}

function CustomRowFields({
  row,
  n,
  today,
  idOf,
  problemOf,
  onChange,
  onRemove,
}: {
  row: CustomRowState;
  n: number;
  today: string;
  idOf: (field: CustomRowField) => string;
  problemOf: (field: CustomRowField) => string | null;
  onChange: (patch: Partial<CustomRowState>) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("schedule.changePlan.custom");
  const label = { id: idOf("label"), problem: problemOf("label") };
  const date = { id: idOf("dueDate"), problem: problemOf("dueDate") };
  const amount = { id: idOf("amount"), problem: problemOf("amount") };

  return (
    <li className="rounded-xl border border-border bg-card p-4">
      <FieldSet className="gap-4">
        <FieldLegend>{t("row", { n })}</FieldLegend>
        <Field data-invalid={label.problem ? true : undefined}>
          <FieldLabel htmlFor={label.id} required>
            {t("label")}
          </FieldLabel>
          <Input
            id={label.id}
            value={row.label}
            maxLength={ROW_LABEL_MAX}
            autoComplete="off"
            required
            onChange={(event) => onChange({ label: event.currentTarget.value })}
            aria-invalid={label.problem ? true : undefined}
            aria-describedby={label.problem ? `${label.id}-error` : undefined}
          />
          {label.problem ? <FieldError id={`${label.id}-error`}>{label.problem}</FieldError> : null}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={date.problem ? true : undefined}>
            <FieldLabel id={`${date.id}-label`} htmlFor={date.id} required>
              {t("dueDate")}
            </FieldLabel>
            <DateInput
              id={date.id}
              labelId={`${date.id}-label`}
              required
              value={row.dueDate}
              onValueChange={(dueDate) => onChange({ dueDate })}
              placeholder={t("datePlaceholder")}
              formatValue={formatDate}
              min={today}
              max={latestCustomDateOf(today)}
              aria-invalid={date.problem ? true : undefined}
              aria-describedby={date.problem ? `${date.id}-error` : undefined}
            />
            {date.problem ? <FieldError id={`${date.id}-error`}>{date.problem}</FieldError> : null}
          </Field>
          <Field data-invalid={amount.problem ? true : undefined}>
            <FieldLabel htmlFor={amount.id} required>
              {t("amount")}
            </FieldLabel>
            <MoneyInput
              id={amount.id}
              required
              value={row.amountPaise}
              onValueChange={(amountPaise) => onChange({ amountPaise })}
              aria-invalid={amount.problem ? true : undefined}
              aria-describedby={amount.problem ? `${amount.id}-error` : undefined}
            />
            {amount.problem ? <FieldError id={`${amount.id}-error`}>{amount.problem}</FieldError> : null}
          </Field>
        </div>
        <div className="flex justify-end border-t border-border pt-3">
          <Button type="button" variant="ghost" onClick={onRemove}>
            <Trash2Icon data-icon="inline-start" aria-hidden="true" />
            {t("remove", { n })}
          </Button>
        </div>
      </FieldSet>
    </li>
  );
}
