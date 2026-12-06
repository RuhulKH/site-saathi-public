"use client";

import {
  byBroker,
  fromIndiaDateTime,
  isExpiryTooSoon,
  isLive,
  planAllocation,
  planRemoval,
  type BrokerPlots,
  type LiveAllocation,
} from "@site-saathi/api/modules/allocations/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, indiaDateKey } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { DateInput } from "@site-saathi/ui/components/date-input";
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
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

type Outputs = inferRouterOutputs<AppRouter>;
type Broker = Outputs["allocations"]["brokers"]["brokers"][number];
type AllocationRow = Outputs["allocations"]["list"]["allocations"][number];
type SavedRemoval = Outputs["allocations"]["remove"];

/** A picked plot with its live status, which decides whether it can be allocated (AC-1). */
export type AllocationPick = { id: string; number: string; status: PlotStatus };

type Translate = ReturnType<typeof useTranslations<"allocations">>;
/** A plot status in words, for the skipped plots. */
type StatusWord = (status: PlotStatus) => string;

/** What a summary says, from the browser's plan (the confirm) or the server's result (after saving). */
type SummaryParts = {
  added: readonly string[];
  updated: readonly string[];
  unchanged: readonly string[];
  expiryCleared: readonly string[];
  replaced: readonly BrokerPlots[];
  madeShared: readonly BrokerPlots[];
  skipped: readonly { number: string | null; reason: string; status: string | null }[];
};

const list = (numbers: readonly string[]) => numbers.join(", ");

/** The broker names a summary uses: the site's live brokers, then the names `allocations.list` carries. */
function namesOf(brokers: readonly Broker[], rows: readonly AllocationRow[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const row of rows) if (row.brokerName) names.set(row.brokerId, row.brokerName);
  for (const broker of brokers) if (broker.name) names.set(broker.id, broker.name);
  return names;
}

/**
 * The server has no number for a picked plot that is gone by the time it saves (`not_found`), but the dialog sent it,
 * so the summary still names it (AC-1, AC-4), as Set aside's does.
 */
function withSentNumbers<T extends { plotId: string; number: string | null }>(
  skipped: readonly T[],
  plots: readonly AllocationPick[],
): T[] {
  const numbers = new Map(plots.map((plot) => [plot.id, plot.number]));
  return skipped.map((skip) => ({ ...skip, number: skip.number ?? numbers.get(skip.plotId) ?? null }));
}

function skippedLine(skipped: SummaryParts["skipped"], t: Translate, statusWord: StatusWord): string | null {
  if (skipped.length === 0) return null;
  const items = skipped.map((skip) =>
    t("summary.skippedItem", {
      number: skip.number ?? "",
      why: skip.reason === "not_found" || !skip.status ? t("summary.removed") : statusWord(skip.status as PlotStatus),
    }),
  );
  return t("summary.skipped", { list: items.join(", ") });
}

/**
 * An Allocate save in words (AC-1 to AC-3): "{Broker B} gets 6 plots: 4 new, 2 updated. {Broker A} loses plots 12, 14.
 * Plot 20 stops being exclusive to {Broker C}. Skipped 30 (Booked)." The same words before saving (the confirm) and
 * after (the server's own result).
 */
export function allocationSummary(
  parts: SummaryParts,
  broker: string,
  names: ReadonlyMap<string, string>,
  t: Translate,
  statusWord: StatusWord,
): string {
  const nameOf = (brokerId: string) => names.get(brokerId) ?? t("summary.aBroker");
  const gets = parts.added.length + parts.updated.length;
  return [
    gets > 0
      ? t("summary.gets", { broker, count: gets, added: parts.added.length, updated: parts.updated.length })
      : t("summary.nothingNew", { broker }),
    ...parts.replaced.map((group) =>
      t("summary.loses", {
        broker: nameOf(group.brokerId),
        count: group.plotNumbers.length,
        numbers: list(group.plotNumbers),
      }),
    ),
    ...parts.madeShared.map((group) =>
      t("summary.stopsExclusive", {
        broker: nameOf(group.brokerId),
        count: group.plotNumbers.length,
        numbers: list(group.plotNumbers),
      }),
    ),
    parts.expiryCleared.length > 0
      ? t("summary.expiryCleared", { count: parts.expiryCleared.length, numbers: list(parts.expiryCleared) })
      : null,
    parts.unchanged.length > 0 ? t("summary.unchanged", { numbers: list(parts.unchanged) }) : null,
    skippedLine(parts.skipped, t, statusWord),
  ]
    .filter((line): line is string => line !== null)
    .join(" ");
}

/** The modes an Allocate save offers (AC-1 to AC-3), with their words. */
const MODE_KEYS = {
  exclusive: { label: "allocate.exclusive", hint: "allocate.exclusiveHint" },
  shared: { label: "allocate.shared", hint: "allocate.sharedHint" },
} as const;

/** True when the confirm should warn: another broker loses or shares plots, or an old expiry goes (AC-2, AC-3). */
function warnsOf(parts: SummaryParts): boolean {
  return parts.replaced.length > 0 || parts.madeShared.length > 0 || parts.expiryCleared.length > 0;
}

/** The live rows the confirm plans from: `allocations.list` as the browser last read it, expiries checked now. */
function liveRowsOf(rows: readonly AllocationRow[], now: Date): LiveAllocation[] {
  return rows.filter((row) => isLive(row, now)).map((row) => ({ ...row, id: `${row.plotId}:${row.brokerId}` }));
}

/** The confirm's plan for an Allocate save, in the summary's terms. */
function planPartsOf(
  plots: readonly AllocationPick[],
  rows: readonly AllocationRow[],
  target: { brokerId: string; exclusive: boolean; expiresAt: Date | null },
): SummaryParts {
  const plan = planAllocation(
    plots.map((plot) => plot.id),
    plots,
    liveRowsOf(rows, new Date()),
    target,
  );
  const numbers = (refs: readonly { number: string }[]) => refs.map((ref) => ref.number);
  return {
    added: numbers(plan.added),
    updated: numbers(plan.updated),
    unchanged: numbers(plan.unchanged),
    expiryCleared: numbers(plan.expiryCleared),
    replaced: byBroker(plan.replaced),
    madeShared: byBroker(plan.madeShared),
    skipped: plan.skipped,
  };
}

type AllocateDialogProps = {
  siteId: string;
  /** The picked plots, in plot order; keep the last ones while the dialog closes. */
  plots: readonly AllocationPick[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The server's summary in words, for the screen to show. */
  onSaved: (summary: string) => void;
};

/**
 * Allocate to broker (AC-1 to AC-3, AC-6): one of the site's live brokers, Exclusive or Shared, and an optional expiry
 * in India time. Before saving it says who gets, loses, or shares which plots, worked out in the browser by the same
 * planner the server runs; after saving, the server's own summary shows on the screen.
 */
export function AllocateDialog({ siteId, plots, open, onOpenChange, onSaved }: AllocateDialogProps) {
  const t = useTranslations("allocations");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("allocate.cancel")}>
        {plots.length > 0 ? (
          // A closed dialog unmounts its form, so each opening starts fresh.
          <AllocateForm siteId={siteId} plots={plots} onDone={() => onOpenChange(false)} onSaved={onSaved} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AllocateForm({
  siteId,
  plots,
  onDone,
  onSaved,
}: {
  siteId: string;
  plots: readonly AllocationPick[];
  onDone: () => void;
  onSaved: (summary: string) => void;
}) {
  const t = useTranslations("allocations");
  const tAll = useTranslations();
  const statusWord = (status: PlotStatus) => tAll(STATUS_MESSAGE_KEYS[status]);
  const id = useId();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const brokers = useQuery(trpc.allocations.brokers.queryOptions({ siteId }));
  const allocations = useQuery(trpc.allocations.list.queryOptions({ siteId }));
  const save = useMutation(trpc.allocations.allocate.mutationOptions());
  const [brokerId, setBrokerId] = useState<string | null>(null);
  const [exclusive, setExclusive] = useState(true);
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState("");
  const [errors, setErrors] = useState<{ broker?: string; expiry?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);

  const rows = allocations.data?.allocations ?? [];
  const names = namesOf(brokers.data?.brokers ?? [], rows);
  const brokerLabel = (value: string | null) => {
    const broker = brokers.data?.brokers.find((candidate) => candidate.id === value);
    return broker
      ? t("allocate.brokerOption", { name: broker.name ?? t("summary.aBroker"), count: broker.livePlots })
      : t("allocate.brokerPlaceholder");
  };
  // Both or neither: no expiry clears an old one (AC-3).
  const expiry = date && time ? fromIndiaDateTime(date, time) : null;
  const expiryIncomplete = (date !== null) !== (time !== "");
  const brokerName = brokerId ? (names.get(brokerId) ?? t("summary.aBroker")) : "";
  const planned =
    brokerId && allocations.data && !expiryIncomplete
      ? planPartsOf(plots, rows, { brokerId, exclusive, expiresAt: expiry })
      : null;
  const preview = planned ? allocationSummary(planned, brokerName, names, t, statusWord) : null;

  const submit = () => {
    setFailure(null);
    const next = {
      broker: brokerId ? undefined : t("allocate.brokerRequired"),
      expiry: expiryIncomplete
        ? t("allocate.expiryIncomplete")
        : date && time && (!expiry || isExpiryTooSoon(expiry, new Date()))
          ? t("allocate.expiryTooSoon")
          : undefined,
    };
    setErrors(next);
    if (next.broker || next.expiry || !brokerId) return;
    save.mutate(
      { siteId, plotIds: plots.map((plot) => plot.id), brokerId, exclusive, expiresAt: expiry ?? undefined },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.allocations.pathKey() });
          if (result.outcome === "broker_not_member") {
            setFailure(t("allocate.brokerNotMember"));
            return;
          }
          if (result.outcome === "expiry_too_soon") {
            setErrors({ expiry: t("allocate.expiryTooSoon") });
            return;
          }
          onSaved(
            allocationSummary(
              { ...result, skipped: withSentNumbers(result.skipped, plots) },
              brokerName,
              names,
              t,
              statusWord,
            ),
          );
          onDone();
        },
        onError: (error) => setFailure(t(isSiteClosed(error) ? "allocate.siteClosed" : "allocate.failed")),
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
        <DialogTitle>{t("allocate.title", { count: plots.length })}</DialogTitle>
        <DialogDescription>{t("allocate.description")}</DialogDescription>
      </DialogHeader>

      <FieldGroup>
        {brokers.isPending ? (
          <p role="status" className="text-base text-muted-foreground">
            {t("allocate.brokersLoading")}
          </p>
        ) : (brokers.data?.brokers.length ?? 0) === 0 ? (
          <Alert>
            <InfoIcon aria-hidden="true" />
            <AlertDescription>{t("allocate.noBrokers")}</AlertDescription>
          </Alert>
        ) : (
          <Field data-invalid={errors.broker ? true : undefined}>
            <FieldLabel htmlFor={`${id}-broker`} required>
              {t("allocate.broker")}
            </FieldLabel>
            <Select
              value={brokerId}
              onValueChange={(value) => {
                setBrokerId(value as string | null);
                setErrors((current) => ({ ...current, broker: undefined }));
              }}
            >
              <SelectTrigger
                id={`${id}-broker`}
                className="w-full"
                aria-invalid={errors.broker ? true : undefined}
                aria-describedby={errors.broker ? `${id}-broker-error` : undefined}
              >
                <SelectValue placeholder={t("allocate.brokerPlaceholder")}>{brokerLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {brokers.data?.brokers.map((broker) => (
                  <SelectItem key={broker.id} value={broker.id}>
                    {t("allocate.brokerOption", {
                      name: broker.name ?? t("summary.aBroker"),
                      count: broker.livePlots,
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${id}-broker-error`}>{errors.broker}</FieldError>
          </Field>
        )}

        <FieldSet>
          <FieldLegend id={`${id}-mode`}>{t("allocate.modeLegend")}</FieldLegend>
          <RadioGroup
            aria-labelledby={`${id}-mode`}
            value={exclusive ? "exclusive" : "shared"}
            onValueChange={(value) => setExclusive(value === "exclusive")}
          >
            {(["exclusive", "shared"] as const).map((value) => (
              <Field key={value} orientation="horizontal">
                <RadioGroupItem id={`${id}-${value}`} value={value} aria-describedby={`${id}-${value}-hint`} />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor={`${id}-${value}`}>{t(MODE_KEYS[value].label)}</FieldLabel>
                  <FieldDescription id={`${id}-${value}-hint`}>{t(MODE_KEYS[value].hint)}</FieldDescription>
                </div>
              </Field>
            ))}
          </RadioGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend>{t("allocate.expiryLegend")}</FieldLegend>
          <FieldDescription id={`${id}-expiry-hint`}>{t("allocate.expiryHint")}</FieldDescription>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={errors.expiry ? true : undefined}>
              <FieldLabel id={`${id}-date-label`} htmlFor={`${id}-date`}>
                {t("allocate.expiryDate")}
              </FieldLabel>
              <DateInput
                id={`${id}-date`}
                labelId={`${id}-date-label`}
                value={date}
                onValueChange={(value) => {
                  setDate(value);
                  setErrors((current) => ({ ...current, expiry: undefined }));
                }}
                placeholder={t("allocate.expiryDatePlaceholder")}
                formatValue={formatDate}
                min={indiaDateKey(new Date())}
                aria-invalid={errors.expiry ? true : undefined}
                aria-describedby={errors.expiry ? `${id}-expiry-hint ${id}-expiry-error` : `${id}-expiry-hint`}
              />
            </Field>
            <Field data-invalid={errors.expiry ? true : undefined}>
              <FieldLabel htmlFor={`${id}-time`}>{t("allocate.expiryTime")}</FieldLabel>
              <Input
                id={`${id}-time`}
                type="time"
                value={time}
                onChange={(event) => {
                  setTime(event.target.value);
                  setErrors((current) => ({ ...current, expiry: undefined }));
                }}
                aria-invalid={errors.expiry ? true : undefined}
                aria-describedby={errors.expiry ? `${id}-expiry-hint ${id}-expiry-error` : `${id}-expiry-hint`}
              />
            </Field>
            {errors.expiry ? (
              <FieldError id={`${id}-expiry-error`} className="sm:col-span-2">
                {errors.expiry}
              </FieldError>
            ) : null}
          </div>
        </FieldSet>
      </FieldGroup>

      {brokerId && allocations.isPending ? (
        <p role="status" className="text-base text-muted-foreground">
          {t("allocate.checking")}
        </p>
      ) : null}
      {planned && preview ? (
        <Alert variant={warnsOf(planned) ? "warning" : "default"}>
          {warnsOf(planned) ? <TriangleAlertIcon aria-hidden="true" /> : <InfoIcon aria-hidden="true" />}
          <AlertDescription>{preview}</AlertDescription>
        </Alert>
      ) : null}

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("allocate.cancel")}
        </Button>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? t("allocate.saving") : t("allocate.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A Remove save in words (AC-4): who lost which plots, and the picked plots that had no such allocation. */
export function removalSummary(
  result: Pick<SavedRemoval, "removed" | "skipped">,
  names: ReadonlyMap<string, string>,
  t: Translate,
): string {
  const notAllocated = result.skipped.filter((skip) => skip.reason === "not_allocated");
  const gone = result.skipped.filter((skip) => skip.reason === "not_found");
  return [
    ...result.removed.map((group) =>
      t("summary.removes", {
        broker: names.get(group.brokerId) ?? t("summary.aBroker"),
        count: group.plotNumbers.length,
        numbers: list(group.plotNumbers),
      }),
    ),
    notAllocated.length > 0
      ? t("summary.notAllocated", { numbers: list(notAllocated.map((skip) => skip.number ?? "")) })
      : null,
    gone.length > 0
      ? t("summary.skipped", {
          list: gone
            .map((skip) => t("summary.skippedItem", { number: skip.number ?? "", why: t("summary.removed") }))
            .join(", "),
        })
      : null,
  ]
    .filter((line): line is string => line !== null)
    .join(" ");
}

/** The Remove dialog's choice for every broker at once. */
const ALL_BROKERS = "all";

type RemoveDialogProps = {
  siteId: string;
  plots: readonly AllocationPick[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (summary: string) => void;
};

/**
 * Remove from broker (AC-4): one live broker, or All brokers, and how many allocations end. The plots go back to the
 * pool, or stay with their remaining sharing brokers.
 */
export function RemoveDialog({ siteId, plots, open, onOpenChange, onSaved }: RemoveDialogProps) {
  const t = useTranslations("allocations");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("remove.cancel")}>
        {plots.length > 0 ? (
          <RemoveForm siteId={siteId} plots={plots} onDone={() => onOpenChange(false)} onSaved={onSaved} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RemoveForm({
  siteId,
  plots,
  onDone,
  onSaved,
}: {
  siteId: string;
  plots: readonly AllocationPick[];
  onDone: () => void;
  onSaved: (summary: string) => void;
}) {
  const t = useTranslations("allocations");
  const id = useId();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const brokers = useQuery(trpc.allocations.brokers.queryOptions({ siteId }));
  const allocations = useQuery(trpc.allocations.list.queryOptions({ siteId }));
  const save = useMutation(trpc.allocations.remove.mutationOptions());
  const [choice, setChoice] = useState<string>(ALL_BROKERS);
  const [failure, setFailure] = useState<string | null>(null);
  const rows = allocations.data?.allocations ?? [];
  const names = namesOf(brokers.data?.brokers ?? [], rows);
  const brokerId = choice === ALL_BROKERS ? null : choice;
  const ending = allocations.data
    ? planRemoval(
        plots.map((plot) => plot.id),
        plots,
        liveRowsOf(rows, new Date()),
        brokerId,
      ).ending.length
    : null;
  const choiceLabel = (value: string | null) =>
    value === ALL_BROKERS || value === null ? t("remove.allBrokers") : (names.get(value) ?? t("summary.aBroker"));

  const submit = () => {
    setFailure(null);
    save.mutate(
      { siteId, plotIds: plots.map((plot) => plot.id), brokerId },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.allocations.pathKey() });
          const summary = removalSummary({ ...result, skipped: withSentNumbers(result.skipped, plots) }, names, t);
          onSaved(
            summary ||
              (brokerId
                ? t("summary.noneToRemove", { broker: names.get(brokerId) ?? t("summary.aBroker") })
                : t("summary.noneToRemoveAll")),
          );
          onDone();
        },
        onError: (error) => setFailure(t(isSiteClosed(error) ? "remove.siteClosed" : "remove.failed")),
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
        <DialogTitle>{t("remove.title", { count: plots.length })}</DialogTitle>
        <DialogDescription>{t("remove.description")}</DialogDescription>
      </DialogHeader>

      <Field>
        <FieldLabel htmlFor={`${id}-broker`}>{t("remove.broker")}</FieldLabel>
        <Select value={choice} onValueChange={(value) => setChoice((value as string | null) ?? ALL_BROKERS)}>
          <SelectTrigger id={`${id}-broker`} className="w-full">
            <SelectValue>{choiceLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_BROKERS}>{t("remove.allBrokers")}</SelectItem>
            {brokers.data?.brokers.map((broker) => (
              <SelectItem key={broker.id} value={broker.id}>
                {broker.name ?? t("summary.aBroker")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {ending === null ? (
        <p role="status" className="text-base text-muted-foreground">
          {t("allocate.checking")}
        </p>
      ) : (
        <p className="text-base text-heading">{t("remove.ending", { count: ending })}</p>
      )}

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("remove.cancel")}
        </Button>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? t("remove.saving") : t("remove.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
