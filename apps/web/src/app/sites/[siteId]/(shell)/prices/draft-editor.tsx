"use client";

import { FACINGS, type Facing } from "@site-saathi/api/modules/maps/doc";
import {
  CHARGE_CODES,
  MAX_CHARGES,
  MAX_PREMIUMS,
  NOTE_MAX_LENGTH,
  PREMIUM_CONDITIONS,
  SCHEDULE_MAX_DAYS,
  SCHEDULE_MIN_LEAD_SECONDS,
  type ChargeBasis,
  type ChargeCode,
  type PremiumCondition,
} from "@site-saathi/api/modules/prices/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, formatDateTime, formatMoney, indiaDateKey, instantInIndia } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import { DateInput } from "@site-saathi/ui/components/date-input";
import {
  Dialog,
  DialogClose,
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
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { Label } from "@site-saathi/ui/components/label";
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { ToggleGroup, ToggleGroupItem } from "@site-saathi/ui/components/toggle-group";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, PlusIcon, SendIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { FACING_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { CHARGE_MESSAGE_KEYS, CONDITION_MESSAGE_KEYS } from "@/i18n/price-keys";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import { DraftPreview, usePricePreview } from "./draft-preview";
import {
  editorStateOf,
  fieldKey,
  isComplete,
  newCharge,
  newPremium,
  sameContent,
  saveCheckOf,
  type ChargeRow,
  type EditorState,
  type FieldProblem,
  type PremiumRow,
} from "./editor-state";
import type { Preview } from "./preview";

type Version = inferRouterOutputs<AppRouter>["prices"]["version"];
type PublishResult = inferRouterOutputs<AppRouter>["prices"]["publish"];
type PricesT = ReturnType<typeof useTranslations<"prices">>;

const PROBLEM_KEYS = {
  amountRequired: "draft.errors.amountRequired",
  facings: "draft.errors.facings",
  tag: "draft.errors.tag",
  label: "draft.errors.label",
  wholeRupees: "draft.errors.wholeRupees",
  tooLarge: "draft.errors.tooLarge",
} as const satisfies Record<FieldProblem, Parameters<PricesT>[0]>;

/** A form wide problem, worded, and whether Reload fixes it. */
type FormError = { message: string; reload: boolean };

/**
 * The draft editor (spec 0010, AC-3): loads the draft for its editor and keeps the edits local until
 * Save. A refetch (another admin's save, AC-7) never overwrites what is being typed; that admin's save
 * shows here as `stale_draft`, with Reload.
 */
export function DraftEditor({ siteId, draftId }: { siteId: string; draftId: string }) {
  const tCommon = useTranslations("common");
  const trpc = useTRPC();
  const version = useQuery(trpc.prices.version.queryOptions({ siteId, priceListId: draftId }));
  // The tags in use on the site's plots, for Tag premiums; null while the plots load.
  const plots = useQuery(trpc.plots.list.queryOptions({ siteId }));
  const tags = useMemo(
    () =>
      plots.data
        ? [...new Set(plots.data.plots.flatMap((plot) => plot.tags))].toSorted((a, b) => a.localeCompare(b))
        : null,
    [plots.data],
  );

  if (version.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (version.isError) {
    return (
      <Alert variant="destructive" role="alert">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {tCommon("loadFailed")}
          <Button variant="outline" size="sm" onClick={() => void version.refetch()}>
            {tCommon("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <DraftForm
      siteId={siteId}
      version={version.data}
      tags={tags}
      onReload={async () => (await version.refetch()).data ?? null}
    />
  );
}

function DraftForm({
  siteId,
  version,
  tags,
  onReload,
}: {
  siteId: string;
  version: Version;
  tags: readonly string[] | null;
  onReload(): Promise<Version | null>;
}) {
  const t = useTranslations("prices");
  const trpc = useTRPC();
  const id = useId();
  const [baseline, setBaseline] = useState<EditorState>(() => editorStateOf(version));
  const [state, setState] = useState<EditorState>(baseline);
  const [token, setToken] = useState(version.updatedAt);
  const [problems, setProblems] = useState<ReadonlyMap<string, FieldProblem>>(new Map());
  const [formError, setFormError] = useState<FormError | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const save = useMutation(trpc.prices.saveDraft.mutationOptions());
  const preview = usePricePreview(siteId, state);

  // AC-19: after a row is added or removed, focus moves to a sensible control, set here by the handler.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(target)?.focus();
  });

  const dirty = !sameContent(state, baseline);
  const complete = isComplete(state);
  const problemOf = (key: string) => {
    const problem = problems.get(key);
    return problem ? t(PROBLEM_KEYS[problem]) : null;
  };

  const onSave = () => {
    const check = saveCheckOf(state);
    if (!check.ok) {
      setProblems(check.problems);
      setFormError({
        message:
          check.duplicate === "duplicate_premium"
            ? t("draft.errors.duplicatePremium")
            : check.duplicate === "duplicate_charge"
              ? t("draft.errors.duplicateCharge")
              : t("draft.errors.fix"),
        reload: false,
      });
      return;
    }
    setProblems(new Map());
    setFormError(null);
    const saving = state;
    save.mutate(
      { siteId, priceListId: version.id, updatedAt: token, ...check.content },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "saved":
              setToken(result.updatedAt);
              setBaseline(saving);
              toast.success(t("draft.savedToast"));
              return;
            case "stale_draft":
              setFormError({ message: t("draft.errors.stale"), reload: true });
              return;
            case "not_draft":
              setFormError({ message: t("draft.errors.notDraft"), reload: true });
              return;
            case "duplicate_premium":
              setFormError({ message: t("draft.errors.duplicatePremium"), reload: false });
              return;
            case "duplicate_charge":
              setFormError({ message: t("draft.errors.duplicateCharge"), reload: false });
          }
        },
        onError: (error) => toast.error(t(isSiteClosed(error) ? "siteClosed" : "draft.errors.failed")),
      },
    );
  };

  const reload = async () => {
    const fresh = await onReload();
    if (!fresh) return;
    const next = editorStateOf(fresh);
    setBaseline(next);
    setState(next);
    setToken(fresh.updatedAt);
    setProblems(new Map());
    setFormError(null);
  };

  const rowId = (list: "premium" | "charge", rowKey: string, field: string) => `${id}-${list}-${rowKey}-${field}`;
  const addPremiumId = `${id}-add-premium`;
  const addChargeId = `${id}-add-charge`;

  const updatePremium = (key: string, patch: Partial<PremiumRow>) =>
    setState((current) => ({
      ...current,
      premiums: current.premiums.map((row) => (row.id === key ? { ...row, ...patch } : row)),
    }));
  const updateCharge = (key: string, patch: Partial<ChargeRow>) =>
    setState((current) => ({
      ...current,
      charges: current.charges.map((row) => (row.id === key ? { ...row, ...patch } : row)),
    }));

  const addPremium = () => {
    const row = newPremium(crypto.randomUUID());
    focusNext.current = rowId("premium", row.id, "condition");
    setState((current) => ({ ...current, premiums: [...current.premiums, row] }));
  };
  const removePremium = (index: number) => {
    const rows = state.premiums;
    const next = rows[index + 1] ?? rows[index - 1];
    focusNext.current = next ? rowId("premium", next.id, "condition") : addPremiumId;
    setState((current) => ({ ...current, premiums: current.premiums.filter((_, at) => at !== index) }));
  };
  const addCharge = () => {
    const row = newCharge(crypto.randomUUID());
    focusNext.current = rowId("charge", row.id, "kind");
    setState((current) => ({ ...current, charges: [...current.charges, row] }));
  };
  const removeCharge = (index: number) => {
    const rows = state.charges;
    const next = rows[index + 1] ?? rows[index - 1];
    focusNext.current = next ? rowId("charge", next.id, "kind") : addChargeId;
    setState((current) => ({ ...current, charges: current.charges.filter((_, at) => at !== index) }));
  };

  const baseRateProblem = problemOf("baseRate");
  // AC-5: Publish waits for saved edits, every amount, and a preview with every live plot priced.
  const publishBlock = dirty
    ? t("draft.publishUnsaved")
    : !complete || preview.status === "no_base_rate"
      ? t("draft.publishMissing")
      : preview.status !== "ready"
        ? t("draft.publishPreview")
        : preview.preview.unpriced.length > 0
          ? t("draft.publishUnpriced")
          : null;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle className="text-lg font-semibold text-heading">
            {t("draft.heading", { version: version.version })}
          </CardTitle>
          <Badge variant={dirty ? "warning" : "secondary"}>{dirty ? t("draft.unsaved") : t("draft.saved")}</Badge>
        </div>
        <CardDescription>
          {version.basedOnVersion === null ? t("draft.blank") : t("draft.basedOn", { version: version.basedOnVersion })}
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-8">
        {formError ? (
          <Alert variant="destructive" role="alert">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center gap-3">
              {formError.message}
              {formError.reload ? (
                <Button variant="outline" size="sm" onClick={() => void reload()}>
                  {t("draft.errors.reload")}
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <FieldGroup className="grid gap-6 md:grid-cols-2">
          <Field data-invalid={baseRateProblem ? true : undefined}>
            <FieldLabel htmlFor={`${id}-base-rate`} required>
              {t("draft.baseRate")}
            </FieldLabel>
            <MoneyInput
              id={`${id}-base-rate`}
              value={state.baseRatePaisePerSqft}
              onValueChange={(value) => setState((current) => ({ ...current, baseRatePaisePerSqft: value }))}
              aria-invalid={baseRateProblem ? true : undefined}
              aria-describedby={`${id}-base-rate-hint${baseRateProblem ? ` ${id}-base-rate-error` : ""}`}
            />
            <FieldDescription id={`${id}-base-rate-hint`}>{t("draft.baseRateHint")}</FieldDescription>
            {baseRateProblem ? <FieldError id={`${id}-base-rate-error`}>{baseRateProblem}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-note`}>{t("draft.note")}</FieldLabel>
            <Input
              id={`${id}-note`}
              maxLength={NOTE_MAX_LENGTH}
              value={state.note}
              onChange={(event) => setState((current) => ({ ...current, note: event.target.value }))}
              aria-describedby={`${id}-note-hint`}
            />
            <FieldDescription id={`${id}-note-hint`}>{t("draft.noteHint")}</FieldDescription>
          </Field>
        </FieldGroup>

        <RowsSection
          titleId={`${id}-premiums-title`}
          title={t("draft.premiums.title")}
          description={t("draft.premiums.description")}
          empty={t("draft.premiums.empty")}
          count={state.premiums.length}
          addId={addPremiumId}
          addLabel={t("draft.premiums.add")}
          limit={MAX_PREMIUMS}
          limitText={t("draft.premiums.limit")}
          onAdd={addPremium}
        >
          {state.premiums.map((row, index) => (
            <PremiumFields
              key={row.id}
              row={row}
              index={index}
              tags={tags}
              idOf={(field) => rowId("premium", row.id, field)}
              problemOf={(field) => problemOf(fieldKey(row.id, field))}
              onChange={(patch) => updatePremium(row.id, patch)}
              onRemove={() => removePremium(index)}
            />
          ))}
        </RowsSection>

        <RowsSection
          titleId={`${id}-charges-title`}
          title={t("draft.charges.title")}
          description={t("draft.charges.description")}
          empty={t("draft.charges.empty")}
          count={state.charges.length}
          addId={addChargeId}
          addLabel={t("draft.charges.add")}
          limit={MAX_CHARGES}
          limitText={t("draft.charges.limit")}
          onAdd={addCharge}
        >
          {state.charges.map((row, index) => (
            <ChargeFields
              key={row.id}
              row={row}
              index={index}
              idOf={(field) => rowId("charge", row.id, field)}
              problemOf={(field) => problemOf(fieldKey(row.id, field))}
              onChange={(patch) => updateCharge(row.id, patch)}
              onRemove={() => removeCharge(index)}
            />
          ))}
        </RowsSection>

        <DraftPreview preview={preview} />
      </CardContent>

      <CardFooter className="flex-col items-stretch md:flex-row md:items-center md:justify-end">
        <Button variant="ghost" className="md:mr-auto" onClick={() => setDiscardOpen(true)}>
          <Trash2Icon data-icon="inline-start" aria-hidden="true" />
          {t("draft.discard")}
        </Button>
        {publishBlock ? (
          <p id={`${id}-publish-block`} className="text-sm text-muted-foreground">
            {publishBlock}
          </p>
        ) : null}
        <Button variant="secondary" loading={save.isPending} onClick={onSave}>
          {save.isPending ? t("draft.saving") : t("draft.save")}
        </Button>
        <Button
          disabled={publishBlock !== null || save.isPending}
          aria-describedby={publishBlock ? `${id}-publish-block` : undefined}
          onClick={() => setPublishOpen(true)}
        >
          <SendIcon data-icon="inline-start" aria-hidden="true" />
          {t("draft.publish")}
        </Button>
      </CardFooter>

      <PublishDialog
        siteId={siteId}
        version={version}
        updatedAt={token}
        summary={preview.status === "ready" ? preview.preview : null}
        open={publishOpen}
        onOpenChange={setPublishOpen}
      />
      <DiscardDialog siteId={siteId} version={version} open={discardOpen} onOpenChange={setDiscardOpen} />
    </Card>
  );
}

function RowsSection({
  titleId,
  title,
  description,
  empty,
  count,
  addId,
  addLabel,
  limit,
  limitText,
  onAdd,
  children,
}: {
  titleId: string;
  title: string;
  description: string;
  empty: string;
  count: number;
  addId: string;
  addLabel: string;
  limit: number;
  limitText: string;
  onAdd: () => void;
  children: React.ReactNode;
}) {
  const full = count >= limit;
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="text-base font-semibold text-heading">
          {title}
        </h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {count === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">{children}</ol>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button id={addId} variant="outline" disabled={full} onClick={onAdd}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {addLabel}
        </Button>
        {full ? <p className="text-sm text-muted-foreground">{limitText}</p> : null}
      </div>
    </section>
  );
}

type RowProps<R, F extends string> = {
  row: R;
  index: number;
  idOf: (field: string) => string;
  problemOf: (field: F) => string | null;
  onChange: (patch: Partial<R>) => void;
  onRemove: () => void;
};

/** A field's hint and problem ids, for `aria-describedby`. */
const describedBy = (...ids: (string | null | false)[]) => ids.filter(Boolean).join(" ") || undefined;

function PremiumFields({
  row,
  index,
  tags,
  idOf,
  problemOf,
  onChange,
  onRemove,
}: RowProps<PremiumRow, "amount" | "facings" | "tag"> & { tags: readonly string[] | null }) {
  const t = useTranslations("prices");
  const tBooking = useTranslations("booking");
  const n = index + 1;
  const amountProblem = problemOf("amount");
  const facingsProblem = problemOf("facings");
  const tagProblem = problemOf("tag");
  const conditionLabel = (value: PremiumCondition) => t(CONDITION_MESSAGE_KEYS[value]);
  const tagLabel = (value: string | null) => value ?? t("draft.premiums.tagPlaceholder");
  const inUse = tags ?? [];
  // A tag a copied version names stays pickable even when no plot carries it now, with a warning
  // that it applies to 0 plots (AC-5); it does not block Publish, since plots can be tagged later.
  const tagUnused = tags !== null && row.tag !== "" && !tags.includes(row.tag);
  const tagOptions = tagUnused ? [row.tag, ...inUse] : inUse;
  const noTags = tags !== null && tagOptions.length === 0;

  return (
    <li className="rounded-lg border border-border bg-card p-4">
      <FieldSet className="gap-4">
        <FieldLegend variant="label" className="mb-3 text-base font-semibold text-heading">
          {t("draft.premiums.row", { n })}
        </FieldLegend>
        <div className="grid gap-4 md:grid-cols-3">
          <Field>
            <Label id={`${idOf("condition")}-label`} htmlFor={idOf("condition")}>
              {t("draft.premiums.condition")}
            </Label>
            <Select
              value={row.when}
              onValueChange={(value) => {
                const when = PREMIUM_CONDITIONS.find((condition) => condition === value);
                if (when) onChange({ when });
              }}
            >
              <SelectTrigger id={idOf("condition")} aria-labelledby={`${idOf("condition")}-label`} className="w-full">
                <SelectValue>{conditionLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {PREMIUM_CONDITIONS.map((condition) => (
                  <SelectItem key={condition} value={condition}>
                    {t(CONDITION_MESSAGE_KEYS[condition])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <Label id={`${idOf("change")}-label`}>{t("draft.premiums.change")}</Label>
            <ToggleGroup
              aria-labelledby={`${idOf("change")}-label`}
              value={[row.change]}
              onValueChange={([next]) => {
                if (next === "adds" || next === "takes_off") onChange({ change: next });
              }}
            >
              <ToggleGroupItem value="adds">{t("draft.premiums.adds")}</ToggleGroupItem>
              <ToggleGroupItem value="takes_off">{t("draft.premiums.takesOff")}</ToggleGroupItem>
            </ToggleGroup>
          </Field>
          <Field data-invalid={amountProblem ? true : undefined}>
            <FieldLabel htmlFor={idOf("amount")} required>
              {t("draft.premiums.amount")}
            </FieldLabel>
            <MoneyInput
              id={idOf("amount")}
              value={row.amountPaise}
              onValueChange={(value) => onChange({ amountPaise: value })}
              aria-invalid={amountProblem ? true : undefined}
              aria-describedby={describedBy(amountProblem !== null && `${idOf("amount")}-error`)}
            />
            {amountProblem ? <FieldError id={`${idOf("amount")}-error`}>{amountProblem}</FieldError> : null}
          </Field>
        </div>

        {row.when === "facing" ? (
          <FieldSet
            data-invalid={facingsProblem ? true : undefined}
            aria-describedby={describedBy(facingsProblem !== null && `${idOf("facings")}-error`)}
            className="gap-2"
          >
            <FieldLegend variant="label">{t("draft.premiums.directions")}</FieldLegend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {FACINGS.map((facing: Facing) => {
                const checkboxId = idOf(`facing-${facing}`);
                return (
                  <Field key={facing} orientation="horizontal" className="min-h-hit">
                    <Checkbox
                      id={checkboxId}
                      checked={row.facings.includes(facing)}
                      onCheckedChange={(checked) =>
                        onChange({
                          facings: checked
                            ? FACINGS.filter((each) => each === facing || row.facings.includes(each))
                            : row.facings.filter((each) => each !== facing),
                        })
                      }
                    />
                    <FieldLabel htmlFor={checkboxId}>{tBooking(FACING_MESSAGE_KEYS[facing])}</FieldLabel>
                  </Field>
                );
              })}
            </div>
            {facingsProblem ? <FieldError id={`${idOf("facings")}-error`}>{facingsProblem}</FieldError> : null}
          </FieldSet>
        ) : null}

        {row.when === "tag" ? (
          <Field data-invalid={tagProblem ? true : undefined} className="md:max-w-sm">
            <Label id={`${idOf("tag")}-label`} htmlFor={idOf("tag")}>
              {t("draft.premiums.tag")}
            </Label>
            <Select
              value={row.tag || null}
              onValueChange={(value) => onChange({ tag: typeof value === "string" ? value : "" })}
              disabled={tagOptions.length === 0}
            >
              <SelectTrigger
                id={idOf("tag")}
                aria-labelledby={`${idOf("tag")}-label`}
                aria-invalid={tagProblem ? true : undefined}
                aria-describedby={describedBy(
                  noTags && `${idOf("tag")}-hint`,
                  tagUnused && `${idOf("tag")}-warning`,
                  tagProblem !== null && `${idOf("tag")}-error`,
                )}
                className="w-full"
              >
                <SelectValue>{tagLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {tagOptions.map((tag) => (
                  <SelectItem key={tag} value={tag}>
                    {tag}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {noTags ? (
              <FieldDescription id={`${idOf("tag")}-hint`}>{t("draft.premiums.noTags")}</FieldDescription>
            ) : null}
            {tagUnused ? (
              <p id={`${idOf("tag")}-warning`} className="flex items-start gap-1.5 text-sm text-warning-text">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {t("draft.premiums.tagUnused")}
              </p>
            ) : null}
            {tagProblem ? <FieldError id={`${idOf("tag")}-error`}>{tagProblem}</FieldError> : null}
          </Field>
        ) : null}
        <div className="flex justify-end border-t border-border pt-3">
          <Button variant="ghost" onClick={onRemove}>
            <Trash2Icon data-icon="inline-start" aria-hidden="true" />
            {t("draft.premiums.remove", { n })}
          </Button>
        </div>
      </FieldSet>
    </li>
  );
}

function ChargeFields({ row, index, idOf, problemOf, onChange, onRemove }: RowProps<ChargeRow, "amount" | "label">) {
  const t = useTranslations("prices");
  const n = index + 1;
  const amountProblem = problemOf("amount");
  const labelProblem = problemOf("label");
  const hint = row.basis === "flat" ? t("draft.charges.flatHint") : t("draft.charges.perSqftHint");
  const chargeLabel = (value: ChargeCode) => t(CHARGE_MESSAGE_KEYS[value]);

  return (
    <li className="rounded-lg border border-border bg-card p-4">
      <FieldSet className="gap-4">
        <FieldLegend variant="label" className="mb-3 text-base font-semibold text-heading">
          {t("draft.charges.row", { n })}
        </FieldLegend>
        <div className="grid gap-4 md:grid-cols-3">
          <Field>
            <Label id={`${idOf("kind")}-label`} htmlFor={idOf("kind")}>
              {t("draft.charges.kind")}
            </Label>
            <Select
              value={row.code}
              onValueChange={(value) => {
                const code = CHARGE_CODES.find((each) => each === value);
                if (code) onChange({ code });
              }}
            >
              <SelectTrigger id={idOf("kind")} aria-labelledby={`${idOf("kind")}-label`} className="w-full">
                <SelectValue>{chargeLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {CHARGE_CODES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {t(CHARGE_MESSAGE_KEYS[code])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <Label id={`${idOf("basis")}-label`}>{t("draft.charges.basis")}</Label>
            <ToggleGroup
              aria-labelledby={`${idOf("basis")}-label`}
              value={[row.basis]}
              onValueChange={([next]) => {
                if (next === "flat" || next === "per_sqft") onChange({ basis: next satisfies ChargeBasis });
              }}
            >
              <ToggleGroupItem value="flat">{t("draft.charges.perPlot")}</ToggleGroupItem>
              <ToggleGroupItem value="per_sqft">{t("draft.charges.perSqft")}</ToggleGroupItem>
            </ToggleGroup>
          </Field>
          <Field data-invalid={amountProblem ? true : undefined}>
            <FieldLabel htmlFor={idOf("amount")}>{t("draft.charges.amount")}</FieldLabel>
            <MoneyInput
              id={idOf("amount")}
              value={row.amountPaise}
              onValueChange={(value) => onChange({ amountPaise: value })}
              aria-invalid={amountProblem ? true : undefined}
              aria-describedby={describedBy(
                `${idOf("amount")}-hint`,
                amountProblem !== null && `${idOf("amount")}-error`,
              )}
            />
            <FieldDescription id={`${idOf("amount")}-hint`}>{hint}</FieldDescription>
            {amountProblem ? <FieldError id={`${idOf("amount")}-error`}>{amountProblem}</FieldError> : null}
          </Field>
        </div>
        {row.code === "custom" ? (
          <Field data-invalid={labelProblem ? true : undefined} className="md:max-w-sm">
            <FieldLabel htmlFor={idOf("label")} required>
              {t("draft.charges.label")}
            </FieldLabel>
            <Input
              id={idOf("label")}
              maxLength={60}
              value={row.label}
              onChange={(event) => onChange({ label: event.target.value })}
              aria-invalid={labelProblem ? true : undefined}
              aria-describedby={describedBy(labelProblem !== null && `${idOf("label")}-error`)}
            />
            {labelProblem ? <FieldError id={`${idOf("label")}-error`}>{labelProblem}</FieldError> : null}
          </Field>
        ) : null}
        <div className="flex justify-end border-t border-border pt-3">
          <Button variant="ghost" onClick={onRemove}>
            <Trash2Icon data-icon="inline-start" aria-hidden="true" />
            {t("draft.charges.remove", { n })}
          </Button>
        </div>
      </FieldSet>
    </li>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Why a publish was refused, in words (AC-6). */
function publishErrorOf(
  t: PricesT,
  result: Exclude<PublishResult, { outcome: "published" }>,
  scheduled: boolean,
): { message: string; details: string[] } {
  switch (result.outcome) {
    case "stale_draft":
      return { message: t("publish.errors.stale"), details: [] };
    case "not_draft":
      return { message: t("publish.errors.notDraft"), details: [] };
    case "upcoming_exists":
      return { message: t("publish.errors.upcoming"), details: [] };
    case "bad_time":
      return { message: scheduled ? t("publish.errors.timeWindow") : t("publish.errors.badTime"), details: [] };
    case "invalid":
      return {
        message: t("publish.errors.invalid"),
        details: result.problems.map((problem) => {
          switch (problem.kind) {
            case "base_rate_missing":
              return t("publish.errors.baseRateMissing");
            case "amount_missing":
              return t("publish.errors.amountMissing");
            case "invalid_content":
              return t("publish.errors.invalidContent");
            case "plot_not_priced":
              return t("publish.errors.plotNotPriced", { number: problem.plotNumber, reason: problem.reason });
          }
        }),
      };
  }
}

/** What publishing changes, from the preview: how many plots change price, and their value before and after. */
function PublishSummary({ summary }: { summary: Preview }) {
  const t = useTranslations("prices");
  const titleId = useId();
  const after = formatMoney(summary.draft.sumPaise);

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-1 rounded-lg bg-muted px-4 py-3 text-base">
      <h3 id={titleId} className="font-semibold text-heading">
        {t("publish.summary.title")}
      </h3>
      <p>{t("publish.summary.changed", { count: summary.changed })}</p>
      <p>
        {summary.inForce
          ? t("publish.summary.value", { before: formatMoney(summary.now.sumPaise), after })
          : t("publish.summary.valueFirst", { after })}
      </p>
      <p>{t("preview.booked", { count: summary.booked })}</p>
    </section>
  );
}

/**
 * Publish (AC-6), after a confirmation on the page that sums up what changes: now, or at a date and time
 * picked in India time, at least a minute and at most a year ahead. The server checks the window again
 * with its own clock, and every plot's price again under the site lock.
 */
function PublishDialog({
  siteId,
  version,
  updatedAt,
  summary,
  open,
  onOpenChange,
}: {
  siteId: string;
  version: Version;
  updatedAt: Date;
  summary: Preview | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("prices");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [today] = useState(() => indiaDateKey(new Date()));
  const [when, setWhen] = useState<"now" | "at">("now");
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState("");
  const [timeProblem, setTimeProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ message: string; details: string[] } | null>(null);
  const publish = useMutation(trpc.prices.publish.mutationOptions());
  const scheduled = when === "at";

  const onPublish = () => {
    setRefusal(null);
    setTimeProblem(null);
    let at: Date | null = null;
    if (scheduled) {
      at = date && time ? instantInIndia(date, time) : null;
      if (!at) {
        setTimeProblem(t("publish.errors.timeRequired"));
        return;
      }
      const lead = at.getTime() - Date.now();
      if (lead < SCHEDULE_MIN_LEAD_SECONDS * 1000 || lead > SCHEDULE_MAX_DAYS * DAY_MS) {
        setTimeProblem(t("publish.errors.timeWindow"));
        return;
      }
    }
    publish.mutate(
      { siteId, priceListId: version.id, updatedAt, when: at ? { kind: "at", at } : { kind: "now" } },
      {
        onSuccess: (result) => {
          if (result.outcome !== "published") {
            setRefusal(publishErrorOf(t, result, scheduled));
            return;
          }
          onOpenChange(false);
          toast.success(
            scheduled
              ? t("publish.scheduled", { version: result.version, date: formatDateTime(result.effectiveFrom) })
              : t("publish.done", { version: result.version }),
          );
          void queryClient.invalidateQueries({ queryKey: trpc.prices.pathKey() });
        },
        onError: (error) => toast.error(t(isSiteClosed(error) ? "siteClosed" : "publish.failed")),
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setRefusal(null);
          setTimeProblem(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent closeLabel={tBooking("panel.close")}>
        <DialogHeader>
          <DialogTitle>{t("publish.title", { version: version.version })}</DialogTitle>
          <DialogDescription>{t("publish.description")}</DialogDescription>
        </DialogHeader>
        {summary ? <PublishSummary summary={summary} /> : null}
        <FieldSet className="gap-3">
          <FieldLegend variant="label">{t("publish.when")}</FieldLegend>
          <RadioGroup value={when} onValueChange={(next) => setWhen(next === "at" ? "at" : "now")}>
            <Field orientation="horizontal">
              <RadioGroupItem id={`${id}-now`} value="now" aria-describedby={`${id}-now-hint`} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor={`${id}-now`}>{t("publish.now")}</FieldLabel>
                <FieldDescription id={`${id}-now-hint`}>{t("publish.nowHint")}</FieldDescription>
              </div>
            </Field>
            <Field orientation="horizontal">
              <RadioGroupItem id={`${id}-at`} value="at" aria-describedby={`${id}-at-hint`} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor={`${id}-at`}>{t("publish.at")}</FieldLabel>
                <FieldDescription id={`${id}-at-hint`}>{t("publish.atHint")}</FieldDescription>
              </div>
            </Field>
          </RadioGroup>
        </FieldSet>
        {scheduled ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={timeProblem ? true : undefined}>
              <FieldLabel id={`${id}-date-label`} htmlFor={`${id}-date`} required>
                {t("publish.date")}
              </FieldLabel>
              <DateInput
                id={`${id}-date`}
                labelId={`${id}-date-label`}
                required
                value={date}
                onValueChange={setDate}
                placeholder={t("publish.datePlaceholder")}
                formatValue={formatDate}
                min={today}
                aria-invalid={timeProblem ? true : undefined}
                aria-describedby={timeProblem ? `${id}-when-error` : undefined}
              />
            </Field>
            <Field data-invalid={timeProblem ? true : undefined}>
              <FieldLabel htmlFor={`${id}-time`} required>
                {t("publish.time")}
              </FieldLabel>
              <Input
                id={`${id}-time`}
                type="time"
                required
                value={time}
                onChange={(event) => setTime(event.target.value)}
                aria-invalid={timeProblem ? true : undefined}
                aria-describedby={timeProblem ? `${id}-when-error` : undefined}
              />
            </Field>
            {timeProblem ? (
              <FieldError id={`${id}-when-error`} className="sm:col-span-2">
                {timeProblem}
              </FieldError>
            ) : null}
          </div>
        ) : null}
        {refusal ? (
          <Alert variant="destructive" role="alert">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription className="flex flex-col gap-2">
              {refusal.message}
              {refusal.details.length > 0 ? (
                <ul className="flex max-h-48 list-disc flex-col gap-1 overflow-y-auto pl-5">
                  {refusal.details.map((detail, index) => (
                    <li key={index}>{detail}</li>
                  ))}
                </ul>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("publish.cancel")}</DialogClose>
          <Button loading={publish.isPending} onClick={onPublish}>
            {publish.isPending
              ? scheduled
                ? t("publish.scheduling")
                : t("publish.publishing")
              : scheduled
                ? t("publish.schedule")
                : t("publish.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Discard the draft (AC-3), after a confirmation on the page. No price changes. */
function DiscardDialog({
  siteId,
  version,
  open,
  onOpenChange,
}: {
  siteId: string;
  version: Version;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("prices");
  const tBooking = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const discard = useMutation(trpc.prices.discard.mutationOptions());

  const onDiscard = () => {
    setFailure(null);
    discard.mutate(
      { siteId, priceListId: version.id },
      {
        onSuccess: (result) => {
          if (result.outcome === "not_draft") {
            setFailure(t("draft.discardNotDraft"));
            return;
          }
          onOpenChange(false);
          toast.success(t("draft.discarded"));
        },
        onError: () => setFailure(t("draft.discardFailed")),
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
          <DialogTitle>{t("draft.discardTitle", { version: version.version })}</DialogTitle>
          <DialogDescription>{t("draft.discardDescription")}</DialogDescription>
        </DialogHeader>
        {failure ? (
          <Alert variant="destructive" role="alert">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("draft.keepDraft")}</DialogClose>
          <Button variant="destructive" loading={discard.isPending} onClick={onDiscard}>
            {discard.isPending ? t("draft.discarding") : t("draft.discardConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
