"use client";

import type { PlanDefinition } from "@site-saathi/api/modules/payments/plan-rules";
import {
  MAX_PLAN_ROWS,
  PAYMENT_PLAN_TYPES,
  PLAN_NAME_MAX,
  ROW_LABEL_MAX,
  type PaymentPlanType,
} from "@site-saathi/api/modules/payments/rules";
import { planSchedule } from "@site-saathi/api/modules/payments/schedule";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@site-saathi/ui/components/input-group";
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { toast } from "@site-saathi/ui/components/sonner";
import { Switch } from "@site-saathi/ui/components/switch";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, PlusIcon, RefreshCwIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { MoneyText } from "@/components/domain/money-text";
import { PlanSummary } from "@/components/domain/plan-summary";
import { PLAN_TYPE_HINT_KEYS, SAMPLE_NOT_APPLICABLE_KEYS } from "@/i18n/plan-keys";
import { PLAN_TYPE_KEYS } from "@/i18n/schedule-keys";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import {
  blankState,
  checkState,
  fieldOrder,
  newRow,
  rowField,
  sharesTotal,
  stateOf,
  type EditorState,
  type Problem,
  type RowField,
  type RowState,
} from "./editor-state";

type Overview = inferRouterOutputs<AppRouter>["paymentPlans"]["overview"];
type PlanTemplate = Overview["plans"][number];
type StageView = Overview["stages"][number];

/** The editor's sample (spec 0011, Screens): ₹9,00,000 of plot price and ₹1,00,000 of charges. */
const SAMPLE_PRICE_PAISE = 9_00_000_00n;
const SAMPLE_CHARGES_PAISE = 1_00_000_00n;

const describedBy = (...ids: (string | null | false)[]) => ids.filter(Boolean).join(" ") || undefined;

/** A problem in words, from `plans.editor.problems`. */
function useProblemText(): (problem: Problem | undefined, field?: string) => string | null {
  const t = useTranslations("plans.editor.problems");
  return (problem, field) => {
    if (!problem) return null;
    switch (problem.kind) {
      case "required":
        return field === "rows" ? t("rowsRequired") : t("required");
      case "too_long":
        return t("tooLong", { max: problem.max });
      case "not_percent":
        return t("notPercent");
      case "percent_range":
        return t("percentRange", { min: problem.min, max: problem.max });
      case "not_whole":
        return t("notWhole");
      case "range":
        return t("range", { min: problem.min, max: problem.max });
      case "stage_required":
        return t("stageRequired");
      case "stage_not_live":
        return t("stageNotLive");
      case "needs_stage_row":
        return t("needsStageRow");
      case "shares_not_whole":
        return t("sharesNotWhole", { total: problem.total });
      case "name_taken":
        return t("nameTaken");
    }
  };
}

/**
 * A plan template's editor (spec 0011, AC-1): its name, its type (chosen once, at create), whether it is the
 * counter's default, and its rules by type, with milestone and custom payments added and removed by keyboard
 * (AC-19). Every field is checked against the server's own limits on save; the sample schedule beside it runs the
 * same `planSchedule` the counter and the booking use.
 */
export function PlanEditor({
  siteId,
  plan,
  stages,
  today,
  onClose,
}: {
  siteId: string;
  /** The plan to edit, or null for a new one. */
  plan: PlanTemplate | null;
  stages: readonly StageView[];
  today: string;
  /** Closes the editor; the saved plan's id when it saved. */
  onClose: (savedId: string | null) => void;
}) {
  const t = useTranslations("plans");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const problemText = useProblemText();
  const id = useId();
  const [state, setState] = useState<EditorState>(() =>
    plan ? stateOf(plan, () => crypto.randomUUID()) : blankState(crypto.randomUUID()),
  );
  /** The version this editor loaded: saving on any other answers `stale`. */
  const [loadedVersion, setLoadedVersion] = useState(plan?.version ?? 0);
  const [submitted, setSubmitted] = useState(false);
  const [serverProblems, setServerProblems] = useState<ReadonlyMap<string, Problem>>(new Map());
  const [failure, setFailure] = useState<{ message: string; reload: boolean } | null>(null);
  const create = useMutation(trpc.paymentPlans.create.mutationOptions());
  const update = useMutation(trpc.paymentPlans.update.mutationOptions());
  const heading = useRef<HTMLHeadingElement>(null);

  // The editor is the next thing to read: move focus to its title.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  // AC-19: after a payment is added or removed, focus moves to a sensible control, set here by the handler.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(target)?.focus();
  });

  const idOf = (field: string) => `${id}-${field.replaceAll(":", "-")}`;
  const checked = checkState(state, new Set(stages.map((stage) => stage.id)));
  const problemAt = (field: string) =>
    problemText(serverProblems.get(field) ?? (submitted ? checked.problems.get(field) : undefined), field);
  const pending = create.isPending || update.isPending;

  const change = (patch: Partial<EditorState>) => {
    setServerProblems(new Map());
    setState((current) => ({ ...current, ...patch }));
  };
  const changeRow = (key: string, patch: Partial<RowState>) => {
    setServerProblems(new Map());
    setState((current) => ({
      ...current,
      rows: current.rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    }));
  };
  const addRow = () => {
    const row = newRow(crypto.randomUUID());
    focusNext.current = idOf(rowField(row.key, "label"));
    setState((current) => ({ ...current, rows: [...current.rows, row] }));
  };
  const removeRow = (index: number) => {
    const next = state.rows[index + 1] ?? state.rows[index - 1];
    focusNext.current = next ? idOf(rowField(next.key, "label")) : idOf("rows");
    setState((current) => ({ ...current, rows: current.rows.filter((_, at) => at !== index) }));
  };

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.overview.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.forCounter.queryKey({ siteId }) }),
    ]);

  /** Server problems by field: a stage archived since shows on each payment that waits for it. */
  const showInvalid = (
    problems: readonly ({ kind: "stage_not_live"; milestoneId: string } | { kind: "type_frozen" })[],
  ) => {
    const fields = new Map<string, Problem>();
    for (const problem of problems) {
      if (problem.kind === "type_frozen") {
        setFailure({ message: t("editor.typeFrozen"), reload: false });
        continue;
      }
      for (const row of state.rows) {
        if (row.due === "stage" && row.milestoneId === problem.milestoneId)
          fields.set(rowField(row.key, "stage"), { kind: "stage_not_live" });
      }
    }
    setServerProblems(fields);
    void refresh();
  };

  const saved = (savedPlan: PlanTemplate, message: string) => {
    toast.success(message);
    void refresh();
    onClose(savedPlan.id);
  };

  // A Closed site (spec 0012) refuses every try, so it gets no Retry.
  const failed = (error: unknown) =>
    isSiteClosed(error)
      ? toast.error(t("siteClosed"))
      : toast.error(t("editor.failed"), { action: { label: t("editor.retry"), onClick: () => save() } });

  const save = () => {
    setSubmitted(true);
    setFailure(null);
    if (checked.plan === null || checked.problems.size > 0) {
      const first = fieldOrder(state).find((field) => checked.problems.has(field));
      if (first) document.getElementById(idOf(first))?.focus();
      return;
    }
    const body = { siteId, name: checked.name, isDefault: state.isDefault, ...checked.plan };
    if (plan === null) {
      create.mutate(body, {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "created":
              saved(result.plan, t("editor.created", { name: result.plan.name }));
              return;
            case "name_taken":
              setServerProblems(new Map([["name", { kind: "name_taken" }]]));
              document.getElementById(idOf("name"))?.focus();
              return;
            case "stale":
              setFailure({ message: t("editor.staleCreate"), reload: false });
              void refresh();
              return;
            case "invalid":
              showInvalid(result.problems);
          }
        },
        onError: failed,
      });
      return;
    }
    update.mutate(
      { ...body, planId: plan.id, expectedVersion: loadedVersion },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "updated":
              saved(result.plan, t("editor.updated", { name: result.plan.name }));
              return;
            case "name_taken":
              setServerProblems(new Map([["name", { kind: "name_taken" }]]));
              document.getElementById(idOf("name"))?.focus();
              return;
            case "stale":
              setFailure({ message: t("editor.stale"), reload: true });
              void refresh();
              return;
            case "invalid":
              showInvalid(result.problems);
          }
        },
        onError: failed,
      },
    );
  };

  /** Starts again from the plan as it is now (after `stale`, the overview has refetched it). */
  const loadLatest = () => {
    if (!plan) return;
    setState(stateOf(plan, () => crypto.randomUUID()));
    setLoadedVersion(plan.version);
    setSubmitted(false);
    setServerProblems(new Map());
    setFailure(null);
    heading.current?.focus();
  };

  const rowsBased = state.type === "milestone" || state.type === "custom";

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 ref={heading} tabIndex={-1} className="outline-none">
            {plan ? t("editor.editTitle", { name: plan.name }) : t("editor.newTitle")}
          </h2>
        </CardTitle>
        <CardDescription>
          {plan ? t("editor.editDescription", { version: loadedVersion }) : t("editor.newDescription")}
        </CardDescription>
      </CardHeader>

      <CardContent className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <form
          id={`${id}-form`}
          noValidate
          className="flex min-w-0 flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {failure ? (
            <Alert variant="destructive" role="alert">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center gap-3">
                {failure.message}
                {failure.reload ? (
                  <Button type="button" variant="outline" size="sm" onClick={loadLatest}>
                    <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                    {t("editor.staleAction")}
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <FieldGroup>
            <TextField
              id={idOf("name")}
              label={t("editor.name")}
              hint={t("editor.nameHint")}
              value={state.name}
              maxLength={PLAN_NAME_MAX}
              problem={problemAt("name")}
              onChange={(name) => change({ name })}
            />

            {plan ? (
              <div className="flex flex-col gap-1">
                <p className="text-sm font-semibold text-heading">{t("editor.typeLabel")}</p>
                <p className="text-base text-heading">{t(PLAN_TYPE_KEYS[state.type])}</p>
                <p className="text-sm text-muted-foreground">{t("editor.typeFixed")}</p>
              </div>
            ) : (
              <FieldSet>
                <FieldLegend id={`${id}-type`}>{t("editor.type")}</FieldLegend>
                <RadioGroup
                  aria-labelledby={`${id}-type`}
                  value={state.type}
                  onValueChange={(value) => change({ type: value as PaymentPlanType })}
                >
                  {PAYMENT_PLAN_TYPES.map((type) => (
                    <Field key={type} orientation="horizontal">
                      <RadioGroupItem
                        id={`${id}-type-${type}`}
                        value={type}
                        aria-describedby={`${id}-type-${type}-hint`}
                      />
                      <div className="flex flex-col gap-0.5">
                        <FieldLabel htmlFor={`${id}-type-${type}`}>{t(PLAN_TYPE_KEYS[type])}</FieldLabel>
                        <FieldDescription id={`${id}-type-${type}-hint`}>
                          {t(PLAN_TYPE_HINT_KEYS[type])}
                        </FieldDescription>
                      </div>
                    </Field>
                  ))}
                </RadioGroup>
              </FieldSet>
            )}

            <div className="flex flex-col gap-1">
              <label className="flex min-h-hit items-center gap-3 text-base font-semibold text-heading">
                <Switch
                  checked={state.isDefault}
                  onCheckedChange={(on) => change({ isDefault: on })}
                  aria-describedby={`${id}-default-hint`}
                />
                {t("editor.isDefault")}
              </label>
              <p id={`${id}-default-hint`} className="text-sm text-muted-foreground">
                {t("editor.isDefaultHint")}
              </p>
            </div>
          </FieldGroup>

          {state.type === "full_payment" ? (
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField
                id={idOf("discount")}
                label={t("editor.discount")}
                hint={t("editor.discountHint")}
                value={state.discount}
                suffix={t("editor.percent")}
                inputMode="decimal"
                problem={problemAt("discount")}
                onChange={(discount) => change({ discount })}
              />
              <TextField
                id={idOf("dueDays")}
                label={t("editor.dueDays")}
                hint={t("editor.dueDaysHint")}
                value={state.dueDays}
                inputMode="numeric"
                problem={problemAt("dueDays")}
                onChange={(dueDays) => change({ dueDays })}
              />
            </div>
          ) : null}

          {state.type === "down_payment_emi" ? (
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField
                id={idOf("downPayment")}
                label={t("editor.downPayment")}
                hint={t("editor.downPaymentHint")}
                value={state.downPayment}
                suffix={t("editor.percent")}
                inputMode="decimal"
                problem={problemAt("downPayment")}
                onChange={(downPayment) => change({ downPayment })}
              />
              <TextField
                id={idOf("downPaymentDueDays")}
                label={t("editor.downPaymentDueDays")}
                hint={t("editor.downPaymentDueDaysHint")}
                value={state.downPaymentDueDays}
                inputMode="numeric"
                problem={problemAt("downPaymentDueDays")}
                onChange={(downPaymentDueDays) => change({ downPaymentDueDays })}
              />
              <TextField
                id={idOf("count")}
                label={t("editor.count")}
                hint={t("editor.countHint")}
                value={state.count}
                inputMode="numeric"
                problem={problemAt("count")}
                onChange={(count) => change({ count })}
              />
              <TextField
                id={idOf("dayOfMonth")}
                label={t("editor.dayOfMonth")}
                hint={t("editor.dayOfMonthHint")}
                value={state.dayOfMonth}
                inputMode="numeric"
                problem={problemAt("dayOfMonth")}
                onChange={(dayOfMonth) => change({ dayOfMonth })}
              />
              <TextField
                id={idOf("startGapMonths")}
                label={t("editor.startGapMonths")}
                hint={t("editor.startGapMonthsHint")}
                value={state.startGapMonths}
                inputMode="numeric"
                className="sm:col-span-2"
                problem={problemAt("startGapMonths")}
                onChange={(startGapMonths) => change({ startGapMonths })}
              />
            </div>
          ) : null}

          {rowsBased ? (
            <section aria-labelledby={`${id}-rows-title`} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <h3 id={`${id}-rows-title`} className="text-base font-semibold text-heading">
                  {t("editor.rows.title")}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {state.type === "milestone" ? t("editor.rows.milestoneDescription") : t("editor.rows.description")}
                </p>
              </div>
              {state.rows.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
                  {t("editor.rows.empty")}
                </p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {state.rows.map((row, index) => (
                    <PlanRowFields
                      key={row.key}
                      row={row}
                      n={index + 1}
                      stages={stages}
                      idOf={(field) => idOf(rowField(row.key, field))}
                      problemOf={(field) => problemAt(rowField(row.key, field))}
                      onChange={(patch) => changeRow(row.key, patch)}
                      onRemove={() => removeRow(index)}
                    />
                  ))}
                </ol>
              )}
              <p className="text-sm font-semibold text-heading tabular-nums" aria-live="polite">
                {t("editor.rows.total", { total: sharesTotal(state.rows) })}
              </p>
              {problemAt("rows") ? <FieldError id={`${idOf("rows")}-error`}>{problemAt("rows")}</FieldError> : null}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  id={idOf("rows")}
                  type="button"
                  variant="outline"
                  disabled={state.rows.length >= MAX_PLAN_ROWS}
                  aria-describedby={problemAt("rows") ? `${idOf("rows")}-error` : undefined}
                  onClick={addRow}
                >
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  {t("editor.rows.add")}
                </Button>
                {state.rows.length >= MAX_PLAN_ROWS ? (
                  <p className="text-sm text-muted-foreground">{t("editor.rows.limit")}</p>
                ) : null}
              </div>
            </section>
          ) : null}
        </form>

        <SampleSchedule plan={checked.plan} stages={stages} today={today} />
      </CardContent>

      <CardFooter className="flex-col-reverse items-stretch md:flex-row md:items-center md:justify-end">
        <Button type="button" variant="outline" onClick={() => onClose(null)}>
          {t("editor.cancel")}
        </Button>
        <Button type="submit" form={`${id}-form`} loading={pending}>
          {pending ? t("editor.saving") : plan ? t("editor.save") : t("editor.create")}
        </Button>
      </CardFooter>
    </Card>
  );
}

/** A labelled text field with its hint and problem, optionally with a unit after it (`%`). */
function TextField({
  id,
  label,
  hint,
  value,
  problem,
  onChange,
  suffix,
  inputMode,
  maxLength,
  className,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  problem: string | null;
  onChange: (value: string) => void;
  suffix?: string;
  inputMode?: "decimal" | "numeric";
  maxLength?: number;
  className?: string;
}) {
  const invalid = problem !== null;
  const control = {
    id,
    value,
    inputMode,
    maxLength,
    autoComplete: "off",
    required: true,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy(hint !== undefined && `${id}-hint`, invalid && `${id}-error`),
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.currentTarget.value),
  };
  return (
    <Field data-invalid={invalid || undefined} className={className}>
      <FieldLabel htmlFor={id} required>
        {label}
      </FieldLabel>
      {suffix ? (
        <InputGroup>
          <InputGroupInput className="tabular-nums" {...control} />
          <InputGroupAddon align="inline-end">
            <InputGroupText>{suffix}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      ) : (
        <Input className={inputMode ? "tabular-nums" : undefined} {...control} />
      )}
      {hint !== undefined ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
      {invalid ? <FieldError id={`${id}-error`}>{problem}</FieldError> : null}
    </Field>
  );
}

/** One payment of a milestone linked or custom plan: its label, share, and when it falls due. */
function PlanRowFields({
  row,
  n,
  stages,
  idOf,
  problemOf,
  onChange,
  onRemove,
}: {
  row: RowState;
  n: number;
  stages: readonly StageView[];
  idOf: (field: RowField) => string;
  problemOf: (field: RowField) => string | null;
  onChange: (patch: Partial<RowState>) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("plans.editor");
  const legendId = `${idOf("label")}-legend`;
  const dueId = `${idOf("label")}-due`;
  const stageProblem = problemOf("stage");
  const stageName = (value: string | null) => stages.find((stage) => stage.id === value)?.name ?? t("rows.chooseStage");

  return (
    <li className="rounded-xl border border-border bg-card p-4">
      <FieldSet className="gap-4">
        <FieldLegend id={legendId}>{t("rows.row", { n })}</FieldLegend>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <TextField
            id={idOf("label")}
            label={t("rows.label")}
            hint={t("rows.labelHint")}
            value={row.label}
            maxLength={ROW_LABEL_MAX}
            problem={problemOf("label")}
            onChange={(label) => onChange({ label })}
          />
          <TextField
            id={idOf("share")}
            label={t("rows.share")}
            value={row.share}
            suffix={t("percent")}
            inputMode="decimal"
            problem={problemOf("share")}
            onChange={(share) => onChange({ share })}
          />
        </div>

        <FieldSet className="gap-3">
          <FieldLegend id={dueId} variant="label">
            {t("rows.due")}
          </FieldLegend>
          <RadioGroup
            aria-labelledby={`${legendId} ${dueId}`}
            value={row.due}
            onValueChange={(value) => onChange({ due: value as RowState["due"] })}
            className="sm:grid-cols-2"
          >
            <Field orientation="horizontal">
              <RadioGroupItem id={`${dueId}-after`} value="after_start" />
              <FieldLabel htmlFor={`${dueId}-after`}>{t("rows.afterStart")}</FieldLabel>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem id={`${dueId}-stage`} value="stage" />
              <FieldLabel htmlFor={`${dueId}-stage`}>{t("rows.atStage")}</FieldLabel>
            </Field>
          </RadioGroup>
        </FieldSet>

        {row.due === "after_start" ? (
          <TextField
            id={idOf("days")}
            label={t("rows.days")}
            hint={t("rows.daysHint")}
            value={row.days}
            inputMode="numeric"
            problem={problemOf("days")}
            onChange={(days) => onChange({ days })}
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {stages.length === 0 ? (
              <p
                id={idOf("stage")}
                tabIndex={-1}
                className="flex items-start gap-1.5 text-sm text-warning-text outline-none"
              >
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {t("rows.noStages")}
              </p>
            ) : (
              <Field data-invalid={stageProblem ? true : undefined}>
                <FieldLabel id={`${idOf("stage")}-label`} htmlFor={idOf("stage")} required>
                  {t("rows.stage")}
                </FieldLabel>
                <Select
                  value={row.milestoneId}
                  onValueChange={(value) => onChange({ milestoneId: value as string | null })}
                >
                  <SelectTrigger
                    id={idOf("stage")}
                    aria-labelledby={`${idOf("stage")}-label`}
                    aria-invalid={stageProblem ? true : undefined}
                    aria-describedby={stageProblem ? `${idOf("stage")}-error` : undefined}
                    className="w-full"
                  >
                    <SelectValue>{stageName}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {stages.map((stage) => (
                      <SelectItem key={stage.id} value={stage.id}>
                        {stage.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {stageProblem ? <FieldError id={`${idOf("stage")}-error`}>{stageProblem}</FieldError> : null}
              </Field>
            )}
            <TextField
              id={idOf("daysToPay")}
              label={t("rows.daysToPay")}
              hint={t("rows.daysToPayHint")}
              value={row.daysToPay}
              inputMode="numeric"
              problem={problemOf("daysToPay")}
              onChange={(daysToPay) => onChange({ daysToPay })}
            />
          </div>
        )}

        <div className="flex justify-end border-t border-border pt-3">
          <Button type="button" variant="ghost" onClick={onRemove}>
            <Trash2Icon data-icon="inline-start" aria-hidden="true" />
            {t("rows.remove", { n })}
          </Button>
        </div>
      </FieldSet>
    </li>
  );
}

/**
 * The sample schedule (spec 0011, Screens): the plan's rows for a plot at a sample price, booked today, through the
 * same `planSchedule` the counter and the booking use. A stage that is not reached yet leaves its rows awaiting it.
 */
function SampleSchedule({
  plan,
  stages,
  today,
}: {
  plan: PlanDefinition | null;
  stages: readonly StageView[];
  today: string;
}) {
  const t = useTranslations("plans.sample");
  const id = useId();
  const [pricePaise, setPricePaise] = useState<bigint | null>(SAMPLE_PRICE_PAISE);
  const [chargesPaise, setChargesPaise] = useState<bigint | null>(SAMPLE_CHARGES_PAISE);
  const plotPricePaise = pricePaise ?? 0n;
  const totalPaise = plotPricePaise + (chargesPaise ?? 0n);
  const schedule =
    plan && totalPaise > 0n
      ? planSchedule({
          plan,
          stages: new Map(stages.map((stage) => [stage.id, stage.reachedOn])),
          startsOn: today,
          plotPricePaise,
          totalPaise,
        })
      : null;

  return (
    <section aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col gap-4 rounded-xl bg-muted/40 p-4">
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="text-base font-semibold text-heading">
          {t("title")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${id}-price`}>{t("price")}</FieldLabel>
          <MoneyInput
            id={`${id}-price`}
            value={pricePaise}
            onValueChange={setPricePaise}
            aria-describedby={`${id}-price-hint`}
          />
          <FieldDescription id={`${id}-price-hint`}>{t("priceHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-charges`}>{t("charges")}</FieldLabel>
          <MoneyInput
            id={`${id}-charges`}
            value={chargesPaise}
            onValueChange={setChargesPaise}
            aria-describedby={`${id}-charges-hint`}
          />
          <FieldDescription id={`${id}-charges-hint`}>{t("chargesHint")}</FieldDescription>
        </Field>
      </div>

      {schedule === null ? (
        <p className="text-sm text-muted-foreground">{t("fix")}</p>
      ) : !schedule.ok ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription>{t(SAMPLE_NOT_APPLICABLE_KEYS[schedule.reason])}</AlertDescription>
        </Alert>
      ) : (
        <>
          <dl className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <dt className="text-muted-foreground">{t("total")}</dt>
              <dd>
                <MoneyText paise={totalPaise} className="text-heading" />
              </dd>
            </div>
            {schedule.discountPaise > 0n ? (
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <dt className="text-muted-foreground">{t("discount")}</dt>
                <dd>
                  <MoneyText paise={-schedule.discountPaise} className="text-heading" />
                </dd>
              </div>
            ) : null}
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <dt className="text-base font-semibold text-heading">{t("payable")}</dt>
              <dd>
                <MoneyText paise={schedule.payablePaise} className="text-xl font-bold text-heading" />
              </dd>
            </div>
          </dl>
          <PlanSummary rows={schedule.rows} stageNames={new Map(stages.map((stage) => [stage.id, stage.name]))} />
        </>
      )}
    </section>
  );
}
