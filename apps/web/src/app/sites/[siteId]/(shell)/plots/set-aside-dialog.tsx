"use client";

import type { SetAsideTargetInput } from "@site-saathi/api/modules/plots/schema";
import {
  closesRequests,
  fieldsOf,
  RESERVED_REASONS,
  SET_ASIDE_NOTE_MAX_LENGTH,
  type ReservedReason,
  type SetAsideFields,
} from "@site-saathi/api/modules/plots/set-aside-rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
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
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { toast } from "@site-saathi/ui/components/sonner";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { RESERVED_REASON_MESSAGE_KEYS } from "@/i18n/request-keys";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

export type SetAsideDetail = inferRouterOutputs<AppRouter>["plots"]["setAsideDetails"]["plots"][number];
type SetAsideResult = inferRouterOutputs<AppRouter>["plots"]["setAside"];
/** A save that went through: what changed and what was skipped, by number and why (AC-3). */
export type SavedSetAside = Extract<SetAsideResult, { outcome: "saved" }>;

/** A plot's set aside fields as its details give them, to compare with a target (AC-4). */
const fieldsOfDetail = (detail: SetAsideDetail): SetAsideFields => ({
  status: detail.status,
  reason: detail.reason,
  siteOwnerId: detail.owner?.siteOwnerId ?? null,
  note: detail.note,
});

/**
 * How many open requests a target closes on these plots (AC-4): the plots whose status or owner it changes. A count
 * for the confirm only; the server closes whatever is open when it saves.
 */
export function closingCountOf(details: readonly SetAsideDetail[], target: SetAsideTargetInput | null): number {
  if (!target) return 0;
  const next = fieldsOf(target);
  return details
    .filter((detail) => closesRequests(fieldsOfDetail(detail), next))
    .reduce((sum, detail) => sum + detail.openRequests, 0);
}

/** The plot a dialog acts on; keep the last one while the dialog closes. */
export type SetAsidePlot = { id: string; number: string };

/** The set aside statuses this dialog offers (AC-1). */
const OFFERED = ["reserved", "owner_share", "not_for_sale"] as const;

type Offered = (typeof OFFERED)[number];

const OFFERED_KEYS = {
  reserved: { label: "setAside.statuses.reserved", hint: "setAside.statusHints.reserved" },
  owner_share: { label: "setAside.statuses.ownerShare", hint: "setAside.statusHints.ownerShare" },
  not_for_sale: { label: "setAside.statuses.notForSale", hint: "setAside.statusHints.notForSale" },
} as const;

const isOffered = (status: string | undefined): status is Offered => OFFERED.some((offered) => offered === status);

/**
 * One save of `plots.setAside` for one plot, worded: the toast on a change, or why it was left as it is. Shared by
 * the Set aside dialog and Make available, so both refresh the same lists.
 */
function useSetAsideSave(siteId: string) {
  const t = useTranslations("plots");
  const tAll = useTranslations();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const save = useMutation(trpc.plots.setAside.mutationOptions());

  /** Words for a one plot save that changed nothing, or null when it changed the plot. */
  const skippedText = (result: SavedSetAside, plot: SetAsidePlot): string | null => {
    const skip = result.skipped[0];
    if (!skip) return null;
    if (skip.why === "unchanged") return t("setAside.unchanged", { number: plot.number });
    if (skip.why === "not_found" || !skip.status) return t("setAside.notFound", { number: plot.number });
    return t("setAside.notEligible", {
      number: plot.number,
      status: tAll(STATUS_MESSAGE_KEYS[skip.status as PlotStatus]),
    });
  };

  /**
   * Saves the target on the plots. One plot: a skip reads as a refusal. Many: every save comes back to `onSaved`, whose
   * caller words what changed and what was skipped (AC-3).
   */
  const run = (
    plots: readonly SetAsidePlot[],
    target: SetAsideTargetInput,
    { onSaved, onRefused }: { onSaved: (result: SavedSetAside) => void; onRefused: (text: string) => void },
  ) => {
    save.mutate(
      { siteId, plotIds: plots.map((plot) => plot.id), target },
      {
        onSuccess: (result) => {
          // The plot event follows within a second; these make the change show at once.
          for (const queryKey of [
            trpc.plots.statusSnapshot.queryKey({ siteId }),
            trpc.plots.setAsideDetails.pathKey(),
            trpc.requests.list.pathKey(),
          ]) {
            void queryClient.invalidateQueries({ queryKey });
          }
          if (result.outcome === "owner_not_listed") {
            onRefused(t("setAside.ownerNotListed"));
            return;
          }
          const only = plots.length === 1 ? plots[0] : undefined;
          const refused = only ? skippedText(result, only) : null;
          if (refused) {
            onRefused(refused);
            return;
          }
          onSaved(result);
        },
        onError: (error) => onRefused(t(isSiteClosed(error) ? "setAside.siteClosed" : "setAside.failed")),
      },
    );
  };

  return { run, pending: save.isPending };
}

type SetAsideDialogProps = {
  siteId: string;
  /** One plot from its panel, or many from Select mode (AC-3); keep the last ones while the dialog closes. */
  plots: readonly SetAsidePlot[];
  /** One plot's current details when it is already set aside: Change starts from them (AC-2). */
  current: SetAsideDetail | null;
  /** The plots' details, for how many open requests the chosen target closes (AC-4). */
  details: readonly SetAsideDetail[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Many plots: what the save changed and skipped, for the screen to word. */
  onSaved?: (result: SavedSetAside) => void;
};

/**
 * Set aside (AC-1) and Change (AC-2) for a builder admin: Reserved with a reason, Owner share for one of the site's
 * live owners, or Not for sale, each with an optional note. Change moves to any other set aside status, reason, owner,
 * or note in one save, never through Available. With no owners listed, Owner share points to Site profile.
 */
export function SetAsideDialog({ siteId, plots, current, details, open, onOpenChange, onSaved }: SetAsideDialogProps) {
  const t = useTranslations("plots");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("setAside.cancel")}>
        {plots.length > 0 ? (
          // A closed dialog unmounts its form, so each opening starts from the plots' details again.
          <SetAsideForm
            siteId={siteId}
            plots={plots}
            current={current}
            details={details}
            onDone={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SetAsideForm({
  siteId,
  plots,
  current,
  details,
  onDone,
  onSaved,
}: {
  siteId: string;
  plots: readonly SetAsidePlot[];
  current: SetAsideDetail | null;
  details: readonly SetAsideDetail[];
  onDone: () => void;
  onSaved?: (result: SavedSetAside) => void;
}) {
  const plot = plots.length === 1 ? plots[0] : undefined;
  const t = useTranslations("plots");
  const tAll = useTranslations();
  const id = useId();
  const [status, setStatus] = useState<Offered>(isOffered(current?.status) ? current.status : "reserved");
  const [reason, setReason] = useState<ReservedReason | null>(current?.reason ?? null);
  const [owner, setOwner] = useState<string | null>(current?.owner?.siteOwnerId ?? null);
  const trpc = useTRPC();
  // The site's live owners and their names (spec 0012), read only once Owner share is chosen.
  const profile = useQuery({ ...trpc.sites.profile.queryOptions({ siteId }), enabled: status === "owner_share" });
  const owners = profile.data?.owners ?? [];
  const ownerLabel = (value: string | null) =>
    owners.find((candidate) => candidate.id === value)?.name ?? t("setAside.ownerPlaceholder");
  const [note, setNote] = useState(current?.note ?? "");
  const [errors, setErrors] = useState<{ reason?: string; owner?: string; note?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const { run, pending } = useSetAsideSave(siteId);
  const reasonLabel = (value: ReservedReason | null) =>
    value ? t(RESERVED_REASON_MESSAGE_KEYS[value]) : t("setAside.reasonPlaceholder");
  const trimmedNote = note.trim() || undefined;
  /** The target as chosen so far, or null while a required field is empty. */
  const target: SetAsideTargetInput | null =
    status === "reserved"
      ? reason
        ? { status: "reserved", reason, note: trimmedNote }
        : null
      : status === "owner_share"
        ? owner
          ? { status: "owner_share", siteOwnerId: owner, note: trimmedNote }
          : null
        : { status: "not_for_sale", note: trimmedNote };
  const closing = closingCountOf(details, target);

  const submit = () => {
    setFailure(null);
    const next = {
      reason: status === "reserved" && !reason ? t("setAside.reasonRequired") : undefined,
      owner: status === "owner_share" && !owner ? t("setAside.ownerRequired") : undefined,
      note: status === "reserved" && reason === "other" && note.trim() === "" ? t("setAside.noteRequired") : undefined,
    };
    setErrors(next);
    if (next.reason || next.owner || next.note) return;
    if (!target) return;
    run(plots, target, {
      onSaved: (result) => {
        const changed = result.changed[0];
        if (plot && changed)
          toast.success(
            t("setAside.saved", { number: plot.number, status: tAll(STATUS_MESSAGE_KEYS[changed.status]) }),
          );
        onSaved?.(result);
        onDone();
      },
      onRefused: setFailure,
    });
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
        <DialogTitle>
          {!plot
            ? t("select.title", { count: plots.length })
            : current
              ? t("setAside.changeTitle", { number: plot.number })
              : t("setAside.title", { number: plot.number })}
        </DialogTitle>
        <DialogDescription>{t("setAside.description")}</DialogDescription>
      </DialogHeader>

      <FieldGroup>
        <FieldSet>
          <FieldLegend id={`${id}-status`}>{t("setAside.statusLegend")}</FieldLegend>
          <RadioGroup
            aria-labelledby={`${id}-status`}
            value={status}
            onValueChange={(value) => {
              if (isOffered(value as string)) setStatus(value as Offered);
            }}
          >
            {OFFERED.map((value) => (
              <Field key={value} orientation="horizontal">
                <RadioGroupItem id={`${id}-${value}`} value={value} aria-describedby={`${id}-${value}-hint`} />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor={`${id}-${value}`}>{t(OFFERED_KEYS[value].label)}</FieldLabel>
                  <FieldDescription id={`${id}-${value}-hint`}>{t(OFFERED_KEYS[value].hint)}</FieldDescription>
                </div>
              </Field>
            ))}
          </RadioGroup>
        </FieldSet>

        {status === "reserved" ? (
          <Field data-invalid={errors.reason ? true : undefined}>
            <FieldLabel htmlFor={`${id}-reason`} required>
              {t("setAside.reason")}
            </FieldLabel>
            <Select
              value={reason}
              onValueChange={(value) => {
                setReason(value as ReservedReason | null);
                setErrors({});
              }}
            >
              <SelectTrigger
                id={`${id}-reason`}
                className="w-full"
                aria-invalid={errors.reason ? true : undefined}
                aria-describedby={errors.reason ? `${id}-reason-error` : undefined}
              >
                <SelectValue placeholder={t("setAside.reasonPlaceholder")}>{reasonLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {RESERVED_REASONS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(RESERVED_REASON_MESSAGE_KEYS[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${id}-reason-error`}>{errors.reason}</FieldError>
          </Field>
        ) : null}

        {status === "owner_share" ? (
          profile.isPending ? (
            <p role="status" className="text-base text-muted-foreground">
              {t("setAside.ownersLoading")}
            </p>
          ) : owners.length === 0 ? (
            <Alert>
              <InfoIcon aria-hidden="true" />
              <AlertDescription className="flex flex-col items-start gap-3">
                {t("setAside.noOwners")}
                <Link href={`/sites/${siteId}/profile` as Route} className={buttonVariants({ variant: "outline" })}>
                  {t("setAside.openProfile")}
                </Link>
              </AlertDescription>
            </Alert>
          ) : (
            <Field data-invalid={errors.owner ? true : undefined}>
              <FieldLabel htmlFor={`${id}-owner`} required>
                {t("setAside.owner")}
              </FieldLabel>
              <Select
                value={owner}
                onValueChange={(value) => {
                  setOwner(value as string | null);
                  setErrors((current) => ({ ...current, owner: undefined }));
                }}
              >
                <SelectTrigger
                  id={`${id}-owner`}
                  className="w-full"
                  aria-invalid={errors.owner ? true : undefined}
                  aria-describedby={errors.owner ? `${id}-owner-error` : undefined}
                >
                  <SelectValue placeholder={t("setAside.ownerPlaceholder")}>{ownerLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {owners.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError id={`${id}-owner-error`}>{errors.owner}</FieldError>
            </Field>
          )
        ) : null}

        <Field data-invalid={errors.note ? true : undefined}>
          <FieldLabel htmlFor={`${id}-note`} required={status === "reserved" && reason === "other"}>
            {t("setAside.note")}
          </FieldLabel>
          <Textarea
            id={`${id}-note`}
            value={note}
            maxLength={SET_ASIDE_NOTE_MAX_LENGTH}
            onChange={(event) => {
              setNote(event.target.value);
              setErrors((current) => ({ ...current, note: undefined }));
            }}
            aria-invalid={errors.note ? true : undefined}
            aria-describedby={errors.note ? `${id}-note-hint ${id}-note-error` : `${id}-note-hint`}
          />
          <FieldDescription id={`${id}-note-hint`}>{t("setAside.noteHint")}</FieldDescription>
          <FieldError id={`${id}-note-error`}>{errors.note}</FieldError>
        </Field>
      </FieldGroup>

      {closing > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription>{t("setAside.closesRequests", { count: closing })}</AlertDescription>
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
          {t("setAside.cancel")}
        </Button>
        <Button type="submit" loading={pending}>
          {pending ? t("setAside.saving") : t("setAside.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

type MakeAvailableDialogProps = {
  siteId: string;
  /** One plot from its panel, or many from Select mode (AC-3). */
  plots: readonly SetAsidePlot[];
  /** Open requests the save will close, from `plots.setAsideDetails` (AC-4); the server closes whatever is open then. */
  openRequests: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Many plots: what the save changed and skipped, for the screen to word. */
  onSaved?: (result: SavedSetAside) => void;
};

/** Make available (AC-2, AC-4): confirms, saying how many open requests close, then clears the reason and note. */
export function MakeAvailableDialog({
  siteId,
  plots,
  openRequests,
  open,
  onOpenChange,
  onSaved,
}: MakeAvailableDialogProps) {
  const plot = plots.length === 1 ? plots[0] : undefined;
  const t = useTranslations("plots");
  const [failure, setFailure] = useState<string | null>(null);
  const { run, pending } = useSetAsideSave(siteId);

  const confirm = () => {
    if (plots.length === 0) return;
    setFailure(null);
    run(
      plots,
      { status: "available" },
      {
        onSaved: (result) => {
          if (plot) toast.success(t("setAside.madeAvailable", { number: plot.number }));
          onSaved?.(result);
          onOpenChange(false);
        },
        onRefused: setFailure,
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
      <DialogContent closeLabel={t("setAside.keep")}>
        {plots.length > 0 ? (
          <div className="grid gap-5">
            <DialogHeader>
              <DialogTitle>
                {plot
                  ? t("setAside.makeAvailableTitle", { number: plot.number })
                  : t("select.makeAvailableTitle", { count: plots.length })}
              </DialogTitle>
              <DialogDescription>{t("setAside.makeAvailableDescription")}</DialogDescription>
            </DialogHeader>
            {openRequests > 0 ? (
              <Alert variant="warning">
                <TriangleAlertIcon aria-hidden="true" />
                <AlertDescription>{t("setAside.closesRequests", { count: openRequests })}</AlertDescription>
              </Alert>
            ) : null}
            {failure ? (
              <Alert variant="destructive" role="alert">
                <CircleAlertIcon aria-hidden="true" />
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("setAside.keep")}
              </Button>
              <Button type="button" loading={pending} onClick={confirm}>
                {pending ? t("setAside.saving") : t("setAside.makeAvailable")}
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
