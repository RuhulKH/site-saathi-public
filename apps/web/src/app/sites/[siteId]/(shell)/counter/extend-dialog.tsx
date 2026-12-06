"use client";

import { fromIndiaDateTime } from "@site-saathi/api/modules/allocations/rules";
import { NOTE_MAX_LENGTH } from "@site-saathi/api/modules/bookings/rules";
import { formatDate, formatDateTime, indiaDateKey, indiaTimeKey } from "@site-saathi/i18n/format";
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
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "@/utils/trpc";

type ExtendableHold = { id: string; plotNumber: string; expiresAt: Date };

/**
 * Extend (spec 0016, AC-6): a builder admin picks a later date and time in India time, up to the latest allowed (now
 * plus the site's token length, on the server's clock), and writes why. The server checks both bounds again and
 * answers with the deadline it holds now, or the latest it allows.
 */
export function ExtendDialog({
  siteId,
  hold,
  latest,
  open,
  onOpenChange,
}: {
  siteId: string;
  hold: ExtendableHold;
  /** Now plus the site's token length, on the server's clock. */
  latest: Date;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const tb = useTranslations("booking");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={tb("panel.close")}>
        {open ? <ExtendForm siteId={siteId} hold={hold} latest={latest} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ExtendForm({
  siteId,
  hold,
  latest,
  onDone,
}: {
  siteId: string;
  hold: ExtendableHold;
  latest: Date;
  onDone: () => void;
}) {
  const t = useTranslations("counter");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  // Starts at the current deadline, which staff move later.
  const [date, setDate] = useState(() => indiaDateKey(hold.expiresAt));
  const [time, setTime] = useState(() => indiaTimeKey(hold.expiresAt));
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ when?: string; note?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const extend = useMutation(trpc.holds.extend.mutationOptions());

  const submit = () => {
    setFailure(null);
    const expiresAt = fromIndiaDateTime(date, time);
    const next = {
      when: !expiresAt
        ? t("extend.errors.whenRequired")
        : expiresAt <= hold.expiresAt
          ? t("extend.errors.notLater", { time: formatDateTime(hold.expiresAt) })
          : expiresAt > latest
            ? t("extend.errors.tooFar", { time: formatDateTime(latest) })
            : undefined,
      note: note.trim() === "" ? t("extend.errors.noteRequired") : undefined,
    };
    setErrors(next);
    if (next.when || next.note || !expiresAt) {
      document.getElementById(next.when ? `${id}-date` : `${id}-note`)?.focus();
      return;
    }
    extend.mutate(
      { siteId, holdId: hold.id, expiresAt, note: note.trim() },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.holds.listActive.pathKey() });
          switch (result.outcome) {
            case "extended":
              toast.success(t("extend.extended", { number: hold.plotNumber, time: formatDateTime(result.expiresAt) }));
              onDone();
              return;
            case "not_later":
              setErrors({ when: t("extend.errors.notLater", { time: formatDateTime(result.expiresAt) }) });
              return;
            case "too_far":
              setErrors({ when: t("extend.errors.tooFar", { time: formatDateTime(result.latest) }) });
              return;
            case "hold_not_active":
              setFailure(t("extend.holdEnded", { number: result.plotNumber }));
          }
        },
        onError: () => setFailure(t("extend.failed")),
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
        <DialogTitle>{t("extend.title", { number: hold.plotNumber })}</DialogTitle>
        <DialogDescription>
          {t("extend.description", { now: formatDateTime(hold.expiresAt), latest: formatDateTime(latest) })}
        </DialogDescription>
      </DialogHeader>

      <FieldGroup>
        <FieldSet data-invalid={errors.when ? true : undefined}>
          <FieldLegend variant="label">{t("extend.when")}</FieldLegend>
          <FieldDescription id={`${id}-when-hint`}>
            {t("extend.latestHint", { time: formatDateTime(latest) })}
          </FieldDescription>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={errors.when ? true : undefined}>
              <FieldLabel id={`${id}-date-label`} htmlFor={`${id}-date`}>
                {t("extend.date")}
              </FieldLabel>
              <DateInput
                id={`${id}-date`}
                labelId={`${id}-date-label`}
                value={date}
                onValueChange={(value) => {
                  setDate(value ?? "");
                  setErrors((current) => ({ ...current, when: undefined }));
                }}
                placeholder={t("extend.datePlaceholder")}
                formatValue={formatDate}
                min={indiaDateKey(hold.expiresAt)}
                max={indiaDateKey(latest)}
                aria-invalid={errors.when ? true : undefined}
                aria-describedby={errors.when ? `${id}-when-hint ${id}-when-error` : `${id}-when-hint`}
              />
            </Field>
            <Field data-invalid={errors.when ? true : undefined}>
              <FieldLabel htmlFor={`${id}-time`}>{t("extend.time")}</FieldLabel>
              <Input
                id={`${id}-time`}
                type="time"
                value={time}
                onChange={(event) => {
                  setTime(event.target.value);
                  setErrors((current) => ({ ...current, when: undefined }));
                }}
                aria-invalid={errors.when ? true : undefined}
                aria-describedby={errors.when ? `${id}-when-hint ${id}-when-error` : `${id}-when-hint`}
              />
            </Field>
            {errors.when ? (
              <FieldError id={`${id}-when-error`} className="sm:col-span-2">
                {errors.when}
              </FieldError>
            ) : null}
          </div>
        </FieldSet>
        <Field data-invalid={errors.note ? true : undefined}>
          <FieldLabel htmlFor={`${id}-note`} required>
            {t("extend.note")}
          </FieldLabel>
          <Textarea
            id={`${id}-note`}
            value={note}
            maxLength={NOTE_MAX_LENGTH}
            required
            onChange={(event) => {
              setNote(event.target.value);
              setErrors((current) => ({ ...current, note: undefined }));
            }}
            aria-invalid={errors.note ? true : undefined}
            aria-describedby={errors.note ? `${id}-note-hint ${id}-note-error` : `${id}-note-hint`}
          />
          <FieldDescription id={`${id}-note-hint`}>{t("extend.noteHint")}</FieldDescription>
          {errors.note ? <FieldError id={`${id}-note-error`}>{errors.note}</FieldError> : null}
        </Field>
      </FieldGroup>

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("extend.cancel")}
        </Button>
        <Button type="submit" loading={extend.isPending}>
          {extend.isPending ? t("extend.extending") : t("extend.confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
