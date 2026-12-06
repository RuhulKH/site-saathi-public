"use client";

import type { KycPerson } from "@site-saathi/api/modules/kyc/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, formatPhone, indiaDateKey } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import { DateInput } from "@site-saathi/ui/components/date-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, ScrollTextIcon, SettingsIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { CONSENT_OUTCOME_KEYS, WITHDRAWAL_OUTCOME_KEYS } from "@/i18n/kyc-keys";
import { useTRPC } from "@/utils/trpc";

import type { KycTarget } from "./kyc-target";
import { useRefreshKyc } from "./use-refresh-kyc";

type ConsentResult = inferRouterOutputs<AppRouter>["kyc"]["recordConsent"];
type WithdrawalResult = inferRouterOutputs<AppRouter>["kyc"]["recordWithdrawal"];

/** Where a builder admin sets the privacy contact, or null for someone who cannot. */
export type BuilderSettingsHref = string | null;

/**
 * Record consent (spec 0017, AC-8): the notice, version 1, filled in with the builder's name and privacy contact, a
 * tick that the customer read it and agrees, and Record consent (`staff_attested`). With no privacy contact it says
 * so, and links builder admins to Builder settings.
 */
export function KycConsentForm({
  siteId,
  target,
  person,
  builderSettingsHref,
  onDone,
  onCancel,
}: {
  siteId: string;
  target: KycTarget;
  person: KycPerson;
  builderSettingsHref: BuilderSettingsHref;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const t = useTranslations("kyc");
  const trpc = useTRPC();
  const refreshKyc = useRefreshKyc(siteId, target);
  const id = useId();
  const notice = useQuery(trpc.kyc.notice.queryOptions({ siteId }));
  const [agreed, setAgreed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const record = useMutation(trpc.kyc.recordConsent.mutationOptions());

  if (notice.isPending) {
    return (
      <>
        <p role="status" className="sr-only">
          {t("consent.loading")}
        </p>
        <Skeleton className="h-48 rounded-lg" />
      </>
    );
  }
  if (notice.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("consent.failed")}
          <Button type="button" variant="outline" onClick={() => void notice.refetch()}>
            {t("consent.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const { contact, builderName, version } = notice.data;
  if (!contact) {
    return (
      <Alert variant="warning">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("consent.noContact")}
          {builderSettingsHref ? (
            <Link href={builderSettingsHref as Route} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <SettingsIcon data-icon="inline-start" aria-hidden="true" />
              {t("consent.setContact")}
            </Link>
          ) : (
            <span>{t("consent.askAdmin")}</span>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  const answered = (result: ConsentResult) => {
    if (result.outcome === "consent_recorded") {
      toast.success(t("consent.recorded"));
      void refreshKyc();
      onDone();
      return;
    }
    setFailure(t(CONSENT_OUTCOME_KEYS[result.outcome]));
    if (result.outcome === "privacy_contact_missing" || result.outcome === "notice_outdated") void notice.refetch();
  };

  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    if (!agreed) {
      document.getElementById(`${id}-agree`)?.focus();
      return;
    }
    record.mutate(
      { siteId, ...target, person, noticeVersion: version, agreed: true },
      {
        onSuccess: answered,
        onError: () => toast.error(t("consent.failedSave"), { action: { label: t("consent.retry"), onClick: submit } }),
      },
    );
  };
  const tickProblem = submitted && !agreed;

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      aria-labelledby={`${id}-heading`}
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
      <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-4">
        <h3 id={`${id}-heading`} className="flex items-center gap-2 text-sm font-semibold text-heading">
          <ScrollTextIcon className="size-4" aria-hidden="true" />
          {t("consent.noticeHeading", { version })}
        </h3>
        <p className="max-w-prose text-sm leading-relaxed text-foreground">
          {t("notice.v1", {
            builder: builderName,
            contactName: contact.name,
            contactMobile: formatPhone(contact.mobile),
            contactEmail: contact.email,
          })}
        </p>
      </section>
      <Field orientation="horizontal" data-invalid={tickProblem || undefined}>
        <Checkbox
          id={`${id}-agree`}
          checked={agreed}
          onCheckedChange={(checked) => setAgreed(checked === true)}
          aria-invalid={tickProblem || undefined}
          aria-describedby={tickProblem ? `${id}-agree-error` : undefined}
          // Inside a Sheet, a press on a non native control starts a swipe that cancels the click.
          data-base-ui-swipe-ignore=""
        />
        <FieldLabel htmlFor={`${id}-agree`}>{t("consent.agree")}</FieldLabel>
      </Field>
      {tickProblem ? <FieldError id={`${id}-agree-error`}>{t("consent.agreeRequired")}</FieldError> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("consent.cancel")}
          </Button>
        ) : null}
        <Button type="submit" loading={record.isPending}>
          {record.isPending ? t("consent.recording") : t("consent.record")}
        </Button>
      </div>
    </form>
  );
}

/** Record consent from a person's card, in a dialog. */
export function KycConsentDialog({
  open,
  onOpenChange,
  ...form
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  target: KycTarget;
  person: KycPerson;
  builderSettingsHref: BuilderSettingsHref;
}) {
  const t = useTranslations("kyc.consent");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("close")} className="md:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {open ? (
          <KycConsentForm {...form} onDone={() => onOpenChange(false)} onCancel={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Record a consent withdrawal (AC-8): the India date it was received, not after today. The data stays; the person's
 * KYC becomes incomplete and loses its verified stamp.
 */
export function KycWithdrawalDialog({
  open,
  onOpenChange,
  siteId,
  target,
  person,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  target: KycTarget;
  person: KycPerson;
}) {
  const t = useTranslations("kyc.withdrawal");
  const tk = useTranslations("kyc");
  const trpc = useTRPC();
  const refreshKyc = useRefreshKyc(siteId, target);
  const id = useId();
  const today = indiaDateKey(new Date());
  const [receivedOn, setReceivedOn] = useState(today);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const record = useMutation(trpc.kyc.recordWithdrawal.mutationOptions());
  const problem = !submitted ? null : receivedOn === "" ? t("required") : receivedOn > today ? t("afterToday") : null;

  const answered = (result: WithdrawalResult) => {
    void refreshKyc();
    if (result.outcome === "withdrawal_recorded") {
      toast.success(t("done"));
      onOpenChange(false);
      return;
    }
    setFailure(tk(WITHDRAWAL_OUTCOME_KEYS[result.outcome]));
  };

  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    if (receivedOn === "" || receivedOn > today) {
      document.getElementById(`${id}-date`)?.focus();
      return;
    }
    record.mutate(
      { siteId, ...target, person, receivedOn },
      { onSuccess: answered, onError: () => toast.error(t("failedSave")) },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("close")}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          noValidate
          className="flex flex-col gap-4"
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
          <Field data-invalid={problem ? true : undefined}>
            <FieldLabel id={`${id}-date-label`} htmlFor={`${id}-date`} required>
              {t("receivedOn")}
            </FieldLabel>
            <DateInput
              id={`${id}-date`}
              labelId={`${id}-date-label`}
              required
              value={receivedOn}
              onValueChange={(value) => setReceivedOn(value ?? "")}
              placeholder={t("datePlaceholder")}
              formatValue={formatDate}
              max={today}
              aria-invalid={problem ? true : undefined}
              aria-describedby={describedBy(`${id}-date-hint`, problem ? `${id}-date-error` : null)}
            />
            <FieldDescription id={`${id}-date-hint`}>{t("receivedOnHint")}</FieldDescription>
            {problem ? <FieldError id={`${id}-date-error`}>{problem}</FieldError> : null}
          </Field>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button type="submit" form={`${id}-form`} variant="destructive" loading={record.isPending}>
            {record.isPending ? t("saving") : t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function describedBy(...ids: (string | null)[]) {
  return ids.filter(Boolean).join(" ") || undefined;
}
