"use client";

import {
  launchTimesProblem,
  MAX_SELECTIONS_LIMIT,
  missingForPublish,
  type LaunchValues,
  type PublishField,
  type TimesRule,
} from "@site-saathi/api/modules/launches/rules";
import { feePerSelectionSchema } from "@site-saathi/api/modules/launches/schema";
import type { AppRouter } from "@site-saathi/api/routers/index";
import {
  formatDate,
  formatMoney,
  formatPhone,
  indiaDateKey,
  indiaTimeKey,
  instantInIndia,
} from "@site-saathi/i18n/format";
import { Alert, AlertAction, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@site-saathi/ui/components/card";
import { DateInput } from "@site-saathi/ui/components/date-input";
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
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { isValidMobile } from "@site-saathi/ui/lib/form-values";
import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, CopyIcon, ExternalLinkIcon, RocketIcon, SettingsIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { DateTimeText } from "@/components/domain/date-time-text";
import { LAUNCH_STATUS_KEYS, PUBLISH_FIELD_KEYS, TIMES_RULE_KEYS } from "@/i18n/launch-keys";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import { CancelLaunch } from "./cancel-launch";

export type LaunchOverview = inferRouterOutputs<AppRouter>["launches"]["get"];
type Launch = NonNullable<LaunchOverview["launch"]>;
type SaveResult = inferRouterOutputs<AppRouter>["launches"]["save"];
type PublishResult = inferRouterOutputs<AppRouter>["launches"]["publish"];

/** The setup form's fields as typed: dates and times as the inputs hold them (India time), the rest as entered. */
type Draft = {
  startDate: string;
  startTime: string;
  closeDate: string;
  closeTime: string;
  deadlineTime: string;
  fee: bigint | null;
  maxSelections: string;
  venueName: string;
  venueAddress: string;
  officeMobile: string;
};

type FieldName = "start" | "close" | "deadline" | "fee" | "maxSelections" | "officeMobile";

function draftOf(launch: Launch | null): Draft {
  const date = (at: Date | null) => (at ? indiaDateKey(at) : "");
  const time = (at: Date | null) => (at ? indiaTimeKey(at) : "");
  return {
    startDate: date(launch?.startsAt ?? null),
    startTime: time(launch?.startsAt ?? null),
    closeDate: date(launch?.onlineClosesAt ?? null),
    closeTime: time(launch?.onlineClosesAt ?? null),
    deadlineTime: time(launch?.cashDeadlineAt ?? null),
    fee: launch?.feePerSelectionPaise ?? null,
    maxSelections: String(launch?.maxSelections ?? 5),
    venueName: launch?.venueName ?? "",
    venueAddress: launch?.venueAddress ?? "",
    officeMobile: launch?.officeMobile ?? "",
  };
}

/** Whether two drafts hold the same values (the fee is a bigint, so no JSON). */
function sameDraft(a: Draft, b: Draft): boolean {
  return (Object.keys(a) as (keyof Draft)[]).every((key) => a[key] === b[key]);
}

/** A date and time pair as an instant: null when both are empty, "partial" when only one is. */
function instantOf(date: string, time: string): Date | null | "partial" {
  if (date === "" && time === "") return null;
  if (date === "" || time === "") return "partial";
  return instantInIndia(date, time) ?? "partial";
}

/** The field a broken time rule is shown on. */
const RULE_FIELD = {
  start_in_past: "start",
  online_after_start: "close",
  deadline_too_early: "deadline",
  deadline_other_day: "deadline",
} as const satisfies Record<TimesRule, FieldName>;

const PUBLISH_FIELD = {
  startsAt: "start",
  onlineClosesAt: "close",
  cashDeadlineAt: "deadline",
  feePerSelectionPaise: "fee",
  officeMobile: "officeMobile",
} as const satisfies Record<PublishField, FieldName>;

/**
 * The Launch setup card (spec 0018, AC-1 to AC-3): the form for builder admins, a read only summary for site staff,
 * the status in words, and the public link once published. Times are entered and shown in India time; the cash
 * deadline is a time on the launch day, so it can never fall on another day.
 */
export function SetupCard({
  siteId,
  overview,
  canManage,
  builderSettingsHref,
  onReload,
}: {
  siteId: string;
  overview: LaunchOverview;
  canManage: boolean;
  builderSettingsHref: string | null;
  onReload: () => void;
}) {
  const t = useTranslations("launch.setup");
  const ts = useTranslations("launch");
  const { launch, ended } = overview;
  const titleId = useId();
  const started = launch?.startsAt ? overview.now.getTime() >= launch.startsAt.getTime() : false;
  const live = launch !== null && !ended;
  const editable = canManage && live && (launch.status === "draft" || !started);

  return (
    <Card aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle id={titleId} className="flex items-center gap-2">
          <RocketIcon aria-hidden="true" className="size-5 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription>{canManage ? t("descriptionAdmin") : t("descriptionStaff")}</CardDescription>
        {launch && !ended ? (
          <CardAction>
            <Badge variant={launch.status === "published" ? "success" : "secondary"}>
              {t("statusLabel", { status: ts(LAUNCH_STATUS_KEYS[launch.status]) })}
            </Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      {launch && launch.status === "published" ? <PublicLink path={overview.publicPath} /> : null}
      {editable ? (
        <SetupForm
          key={`${launch.id}:${launch.version}`}
          siteId={siteId}
          overview={overview}
          builderSettingsHref={builderSettingsHref}
          onReload={onReload}
          extraAction={<CancelLaunch siteId={siteId} launch={launch} onDone={onReload} />}
        />
      ) : live ? (
        <>
          <CardContent>
            <SetupFacts launch={launch} />
          </CardContent>
          {canManage ? (
            <CardFooter className="border-t">
              <CancelLaunch siteId={siteId} launch={launch} onDone={onReload} />
            </CardFooter>
          ) : null}
        </>
      ) : (
        <CardContent>
          {launch ? (
            <div className="mb-6 flex flex-col gap-3">
              <Badge variant="secondary">{t("statusLabel", { status: ts(LAUNCH_STATUS_KEYS[launch.status]) })}</Badge>
              {launch.cancelReason ? (
                <p className="text-base text-heading">{t("cancelledBecause", { reason: launch.cancelReason })}</p>
              ) : null}
              <SetupFacts launch={launch} />
            </div>
          ) : null}
          <p className="text-base font-semibold text-heading">{t("noneTitle")}</p>
          <p className="text-base text-muted-foreground">{canManage ? t("noneAdmin") : t("noneStaff")}</p>
          {canManage ? (
            <SetupForm
              key="new"
              siteId={siteId}
              overview={{ ...overview, launch: null, ended: false }}
              builderSettingsHref={builderSettingsHref}
              onReload={onReload}
              embedded
            />
          ) : null}
        </CardContent>
      )}
    </Card>
  );
}

/** The public page's path, with Copy (the full link from this browser's origin) and Open. */
function PublicLink({ path }: { path: string }) {
  const t = useTranslations("launch.setup");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  };
  return (
    <CardContent className="pb-0">
      <div className="flex flex-col gap-3 rounded-lg border bg-muted p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-semibold text-heading">{t("publicLink")}</p>
          <p className="text-sm break-all text-muted-foreground">{path}</p>
          <p className="text-sm text-muted-foreground">{t("publicLinkHint")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void copy()}>
            <CopyIcon data-icon="inline-start" aria-hidden="true" />
            {t("copy")}
          </Button>
          <Link href={path as Route} target="_blank" className={buttonVariants({ variant: "ghost" })}>
            <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
            {t("publicLink")}
          </Link>
        </div>
      </div>
    </CardContent>
  );
}

/** The setup as words, for site staff and for a launch past its start. */
export function SetupFacts({ launch }: { launch: Launch }) {
  const t = useTranslations("launch.setup");
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-0.5 border-b py-3 last:border-0 md:flex-row md:gap-4">
      <dt className="text-sm text-muted-foreground md:w-56 md:shrink-0">{label}</dt>
      <dd className="font-medium text-heading">{value}</dd>
    </div>
  );
  const at = (value: Date | null) => (value ? <DateTimeText value={value} /> : t("notSet"));
  const venue = [launch.venueName, launch.venueAddress].filter(Boolean).join(", ");
  return (
    <dl className="flex flex-col">
      {row(t("start"), at(launch.startsAt))}
      {row(t("selectionOpens"), at(launch.selectionOpensAt))}
      {row(t("onlineCloses"), at(launch.onlineClosesAt))}
      {row(t("cashDeadline"), at(launch.cashDeadlineAt))}
      {row(
        t("fee"),
        launch.feePerSelectionPaise === null
          ? t("notSet")
          : t("feeValue", { fee: formatMoney(launch.feePerSelectionPaise), cap: launch.maxSelections }),
      )}
      {row(t("venue"), venue || t("venueSite"))}
      {row(t("officeMobile"), launch.officeMobile ? formatPhone(launch.officeMobile) : t("notSet"))}
    </dl>
  );
}

function SetupForm({
  siteId,
  overview,
  builderSettingsHref,
  onReload,
  embedded = false,
  extraAction = null,
}: {
  siteId: string;
  overview: LaunchOverview;
  builderSettingsHref: string | null;
  onReload: () => void;
  embedded?: boolean;
  /** Cancel launch, beside Save, for a launch that exists. */
  extraAction?: React.ReactNode;
}) {
  const t = useTranslations("launch.setup");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const id = useId();
  const { launch } = overview;
  const published = launch?.status === "published";
  const [draft, setDraft] = useState<Draft>(() => draftOf(launch));
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [failure, setFailure] = useState<{ text: string; reload: boolean } | null>(null);
  const save = useMutation(trpc.launches.save.mutationOptions());
  const publish = useMutation(trpc.launches.publish.mutationOptions());
  const busy = save.isPending || publish.isPending;
  const fieldId = (name: string) => `${id}-${name}`;

  const set =
    <K extends keyof Draft>(key: K, field?: FieldName) =>
    (value: Draft[K]) => {
      setDraft((current) => ({ ...current, [key]: value }));
      if (field) setErrors((current) => ({ ...current, [field]: undefined }));
    };

  /** The form as the API takes it, or the problems found before any call. */
  const read = (forPublish: boolean): { values: LaunchValues } | { problems: Partial<Record<FieldName, string>> } => {
    const problems: Partial<Record<FieldName, string>> = {};
    const startsAt = instantOf(draft.startDate, draft.startTime);
    const onlineClosesAt = instantOf(draft.closeDate, draft.closeTime);
    const cashDeadlineAt = instantOf(draft.startDate === "" ? "" : draft.startDate, draft.deadlineTime);
    if (startsAt === "partial") problems.start = t("errors.dateTime");
    if (onlineClosesAt === "partial") problems.close = t("errors.dateTime");
    if (cashDeadlineAt === "partial" || (draft.deadlineTime !== "" && draft.startDate === "")) {
      problems.deadline = t("errors.dateTime");
    }
    if (draft.fee !== null && !feePerSelectionSchema.safeParse(draft.fee).success) problems.fee = t("errors.fee");
    const cap = Number(draft.maxSelections);
    if (!Number.isInteger(cap) || cap < 1 || cap > MAX_SELECTIONS_LIMIT)
      problems.maxSelections = t("errors.maxSelections");
    if (draft.officeMobile !== "" && !isValidMobile(draft.officeMobile))
      problems.officeMobile = t("errors.officeMobile");
    if (Object.keys(problems).length > 0) return { problems };

    const values: LaunchValues = {
      startsAt: startsAt as Date | null,
      onlineClosesAt: onlineClosesAt as Date | null,
      cashDeadlineAt: cashDeadlineAt as Date | null,
      feePerSelectionPaise: draft.fee,
      maxSelections: cap,
      venueName: draft.venueName.trim() || null,
      venueAddress: draft.venueAddress.trim() || null,
      officeMobile: draft.officeMobile || null,
    };
    const complete = forPublish || published;
    if (complete) {
      for (const field of missingForPublish(values)) problems[PUBLISH_FIELD[field]] = t("errors.required");
      if (Object.keys(problems).length > 0) return { problems };
    }
    const rule = launchTimesProblem(values, overview.now, { complete });
    if (rule) return { problems: { [RULE_FIELD[rule]]: tl(TIMES_RULE_KEYS[rule]) } };
    return { values };
  };

  const focusFirst = (problems: Partial<Record<FieldName, string>>) => {
    const order: FieldName[] = ["start", "close", "deadline", "fee", "maxSelections", "officeMobile"];
    const first = order.find((name) => problems[name]);
    if (first)
      document
        .getElementById(fieldId(first === "close" ? "close-date" : first === "start" ? "start-date" : first))
        ?.focus();
  };

  const saveOutcome = (result: SaveResult | PublishResult): string | null => {
    switch (result.outcome) {
      case "saved":
      case "published":
        return null;
      case "stale":
        setFailure({ text: t("outcome.stale"), reload: true });
        return "failed";
      case "launch_exists":
        setFailure({ text: t("outcome.launchExists"), reload: true });
        return "failed";
      case "fee_frozen":
        setErrors({ fee: t("outcome.feeFrozen") });
        return "failed";
      case "cap_below_allowed":
        setErrors({ maxSelections: t("outcome.capBelowAllowed", { count: result.maxAllowed }) });
        return "failed";
      case "invalid_times":
        setErrors({ [RULE_FIELD[result.rule]]: tl(TIMES_RULE_KEYS[result.rule]) });
        return "failed";
      case "started":
        setFailure({ text: t("outcome.started"), reload: true });
        return "failed";
      case "not_editable":
        setFailure({ text: t("outcome.notEditable"), reload: true });
        return "failed";
      case "incomplete": {
        const problems: Partial<Record<FieldName, string>> = {};
        for (const field of result.missing) problems[PUBLISH_FIELD[field]] = t("errors.required");
        setErrors(problems);
        setFailure({ text: t("outcome.incomplete"), reload: false });
        return "failed";
      }
      case "site_not_open":
        setFailure({ text: t("outcome.siteNotOpen"), reload: false });
        return "failed";
      case "privacy_contact_missing":
        setFailure({ text: t("outcome.privacyContactMissing"), reload: false });
        return "failed";
    }
  };

  const failed = (error: unknown) =>
    setFailure({ text: isSiteClosed(error) ? t("outcome.siteClosed") : t("failedSave"), reload: false });

  const submit = async (andPublish: boolean) => {
    setFailure(null);
    const read_ = read(andPublish);
    if ("problems" in read_) {
      setErrors(read_.problems);
      focusFirst(read_.problems);
      return;
    }
    setErrors({});
    try {
      let current = launch;
      const dirty = !launch || !sameDraft(draftOf(launch), draft);
      if (dirty) {
        const saved = await save.mutateAsync({
          siteId,
          launchId: launch?.id ?? null,
          expectedVersion: launch?.version ?? null,
          values: read_.values,
        });
        if (saveOutcome(saved) || saved.outcome !== "saved") return;
        current = saved.launch;
        if (!andPublish) toast.success(t("saved"));
      }
      if (andPublish && current) {
        const result = await publish.mutateAsync({ siteId, launchId: current.id, expectedVersion: current.version });
        if (saveOutcome(result)) {
          onReload();
          return;
        }
        toast.success(t("published"));
      }
      onReload();
    } catch (error) {
      failed(error);
    }
  };

  const fieldError = (name: FieldName) =>
    errors[name] ? <FieldError id={fieldId(`${name}-error`)}>{errors[name]}</FieldError> : null;
  const describedBy = (name: FieldName, hint?: string) =>
    [hint, errors[name] ? fieldId(`${name}-error`) : null].filter(Boolean).join(" ") || undefined;
  const isDraft = !launch || launch.status === "draft";

  const body = (
    <form
      id={fieldId("form")}
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure.text}</AlertDescription>
          {failure.reload ? (
            <AlertAction>
              <Button type="button" variant="outline" size="sm" onClick={onReload}>
                {t("outcome.reload")}
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}
      {isDraft && !overview.privacyContactSet ? (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("privacyMissing")}
            {builderSettingsHref ? (
              <Link href={builderSettingsHref as Route} className={buttonVariants({ variant: "outline", size: "sm" })}>
                <SettingsIcon data-icon="inline-start" aria-hidden="true" />
                {t("setContact")}
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup className="grid gap-6 lg:grid-cols-2">
        <DateTimeField
          idOf={fieldId}
          name="start"
          legend={t("start")}
          hint={t("startHint")}
          date={draft.startDate}
          time={draft.startTime}
          onDate={set("startDate", "start")}
          onTime={set("startTime", "start")}
          error={errors.start}
        />
        <DateTimeField
          idOf={fieldId}
          name="close"
          legend={t("onlineCloses")}
          hint={t("onlineClosesHint")}
          date={draft.closeDate}
          time={draft.closeTime}
          onDate={set("closeDate", "close")}
          onTime={set("closeTime", "close")}
          error={errors.close}
        />
        <Field data-invalid={errors.deadline ? true : undefined}>
          <FieldLabel htmlFor={fieldId("deadline")}>{t("cashDeadline")}</FieldLabel>
          <Input
            id={fieldId("deadline")}
            type="time"
            value={draft.deadlineTime}
            onChange={(event) => set("deadlineTime", "deadline")(event.target.value)}
            aria-invalid={errors.deadline ? true : undefined}
            aria-describedby={describedBy("deadline", fieldId("deadline-hint"))}
          />
          <FieldDescription id={fieldId("deadline-hint")}>
            {draft.startDate ? t("cashDeadlineHintOn", { date: formatDate(draft.startDate) }) : t("cashDeadlineHint")}
          </FieldDescription>
          {fieldError("deadline")}
        </Field>
        <Field data-invalid={errors.fee ? true : undefined}>
          <FieldLabel htmlFor={fieldId("fee")}>{t("fee")}</FieldLabel>
          <MoneyInput
            id={fieldId("fee")}
            value={draft.fee}
            onValueChange={set("fee", "fee")}
            disabled={overview.feeFrozen}
            aria-invalid={errors.fee ? true : undefined}
            aria-describedby={describedBy("fee", fieldId("fee-hint"))}
          />
          <FieldDescription id={fieldId("fee-hint")}>
            {overview.feeFrozen ? t("feeFrozen") : t("feeHint")}
          </FieldDescription>
          {fieldError("fee")}
        </Field>
        <Field data-invalid={errors.maxSelections ? true : undefined}>
          <FieldLabel htmlFor={fieldId("maxSelections")}>{t("maxSelections")}</FieldLabel>
          <Input
            id={fieldId("maxSelections")}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_SELECTIONS_LIMIT}
            value={draft.maxSelections}
            onChange={(event) => set("maxSelections", "maxSelections")(event.target.value)}
            aria-invalid={errors.maxSelections ? true : undefined}
            aria-describedby={describedBy("maxSelections", fieldId("maxSelections-hint"))}
          />
          <FieldDescription id={fieldId("maxSelections-hint")}>{t("maxSelectionsHint")}</FieldDescription>
          {fieldError("maxSelections")}
        </Field>
        <Field data-invalid={errors.officeMobile ? true : undefined}>
          <FieldLabel htmlFor={fieldId("officeMobile")}>{t("officeMobile")}</FieldLabel>
          <PhoneInput
            id={fieldId("officeMobile")}
            value={draft.officeMobile}
            onValueChange={set("officeMobile", "officeMobile")}
            aria-invalid={errors.officeMobile ? true : undefined}
            aria-describedby={describedBy("officeMobile", fieldId("officeMobile-hint"))}
          />
          <FieldDescription id={fieldId("officeMobile-hint")}>{t("officeMobileHint")}</FieldDescription>
          {fieldError("officeMobile")}
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("venueName")}>{t("venueName")}</FieldLabel>
          <Input
            id={fieldId("venueName")}
            value={draft.venueName}
            maxLength={120}
            onChange={(event) => set("venueName")(event.target.value)}
            aria-describedby={fieldId("venue-hint")}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={fieldId("venueAddress")}>{t("venueAddress")}</FieldLabel>
          <Textarea
            id={fieldId("venueAddress")}
            value={draft.venueAddress}
            maxLength={500}
            className="min-h-20"
            onChange={(event) => set("venueAddress")(event.target.value)}
            aria-describedby={fieldId("venue-hint")}
          />
          <FieldDescription id={fieldId("venue-hint")}>{t("venueHint")}</FieldDescription>
        </Field>
      </FieldGroup>
    </form>
  );

  const actions = (
    <div className="flex flex-wrap justify-end gap-3">
      <Button
        type="submit"
        form={fieldId("form")}
        variant={isDraft ? "outline" : "default"}
        loading={save.isPending && !publish.isPending}
        disabled={busy}
      >
        {save.isPending ? t("saving") : launch ? t("save") : t("create")}
      </Button>
      {isDraft ? (
        <Button type="button" loading={publish.isPending} disabled={busy} onClick={() => void submit(true)}>
          {publish.isPending ? t("publishing") : t("publish")}
        </Button>
      ) : null}
    </div>
  );

  if (embedded) {
    return (
      <div className="mt-6 flex flex-col gap-6">
        {body}
        {actions}
      </div>
    );
  }
  return (
    <>
      <CardContent>{body}</CardContent>
      <CardFooter className="flex flex-wrap justify-between gap-3 border-t">
        <div>{extraAction}</div>
        {actions}
      </CardFooter>
    </>
  );
}

/** A date and time pair, entered in India time, with its hint and error. */
function DateTimeField({
  idOf,
  name,
  legend,
  hint,
  date,
  time,
  onDate,
  onTime,
  error,
}: {
  idOf: (name: string) => string;
  name: "start" | "close";
  legend: string;
  hint: string;
  date: string;
  time: string;
  onDate: (value: string) => void;
  onTime: (value: string) => void;
  error: string | undefined;
}) {
  const t = useTranslations("launch.setup");
  const describedBy = [idOf(`${name}-hint`), error ? idOf(`${name}-error`) : null].filter(Boolean).join(" ");
  return (
    <FieldSet data-invalid={error ? true : undefined}>
      <FieldLegend variant="label">{legend}</FieldLegend>
      <FieldDescription id={idOf(`${name}-hint`)}>{hint}</FieldDescription>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel id={idOf(`${name}-date-label`)} htmlFor={idOf(`${name}-date`)}>
            {t("date")}
          </FieldLabel>
          <DateInput
            id={idOf(`${name}-date`)}
            labelId={idOf(`${name}-date-label`)}
            value={date || null}
            onValueChange={(value) => onDate(value ?? "")}
            placeholder={t("datePlaceholder")}
            formatValue={formatDate}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
        </Field>
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor={idOf(`${name}-time`)}>{t("time")}</FieldLabel>
          <Input
            id={idOf(`${name}-time`)}
            type="time"
            value={time}
            onChange={(event) => onTime(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
        </Field>
        {error ? (
          <FieldError id={idOf(`${name}-error`)} className="sm:col-span-2">
            {error}
          </FieldError>
        ) : null}
      </div>
    </FieldSet>
  );
}
