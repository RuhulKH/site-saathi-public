"use client";

import { ADDRESS_MAX_LENGTH, normalizeAadhaar, normalizePan } from "@site-saathi/api/modules/kyc/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertAction, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, CircleCheckIcon, InfoIcon, ScrollTextIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { NUMBER_FIELD_KEYS } from "@/i18n/kyc-keys";
import { useTRPC } from "@/utils/trpc";

import { NumberPair, numberProblem } from "../bookings/[bookingId]/kyc-number-pair";
import { KycSlots } from "../bookings/[bookingId]/kyc-slots";

type Mine = inferRouterOutputs<AppRouter>["kyc"]["mine"];
type PersonKyc = NonNullable<Mine["kyc"]>;
type SaveResult = inferRouterOutputs<AppRouter>["kyc"]["saveMine"];
type ConsentResult = inferRouterOutputs<AppRouter>["kyc"]["consentMine"];
type NumberField = "aadhaar" | "pan";

/**
 * A customer's own KYC basics (spec 0018, AC-9) through spec 0017's `kyc.saveMine` and `kyc.consentMine`: the
 * address, the Aadhaar typed twice, and the consent notice, with PAN and photos offered as optional. Once the site
 * office verifies it, it shows read only.
 */
export function MyKyc({
  siteId,
  kyc,
  notice,
  onChanged,
}: {
  siteId: string;
  kyc: PersonKyc;
  notice: Mine["notice"];
  onChanged: () => void;
}) {
  const t = useTranslations("launch.mine");
  if (kyc.verified) {
    return (
      <Alert variant="info">
        <InfoIcon aria-hidden="true" />
        <AlertDescription>{t("lockedVerified")}</AlertDescription>
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-8">
      <BasicsForm siteId={siteId} kyc={kyc} onChanged={onChanged} />
      <Consent siteId={siteId} kyc={kyc} notice={notice} onChanged={onChanged} />
      <KycSlots
        siteId={siteId}
        target="self"
        kyc={kyc}
        onUploaded={() => {
          onChanged();
        }}
      />
    </div>
  );
}

function BasicsForm({ siteId, kyc, onChanged }: { siteId: string; kyc: PersonKyc; onChanged: () => void }) {
  const t = useTranslations("launch.mine");
  const ts = useTranslations("kyc.sheet");
  const trpc = useTRPC();
  const id = useId();
  const [address, setAddress] = useState(kyc.address ?? "");
  const [changingAadhaar, setChangingAadhaar] = useState(kyc.aadhaar === null);
  const [aadhaar, setAadhaar] = useState({ first: "", second: "" });
  const [changingPan, setChangingPan] = useState(kyc.pan === null && !kyc.noPanForm60);
  const [pan, setPan] = useState({ first: "", second: "" });
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<{ text: string; reload: boolean } | null>(null);
  const [serverProblem, setServerProblem] = useState<Partial<Record<NumberField, string>>>({});
  // The typed numbers ride in the mutation's variables: drop them from the cache once the save is over (AC-19).
  const save = useMutation({ ...trpc.kyc.saveMine.mutationOptions(), gcTime: 0 });
  const fieldId = (name: string) => `${id}-${name}`;

  const problems = {
    aadhaar: changingAadhaar ? numberProblem("aadhaar", aadhaar.first, aadhaar.second, true) : null,
    pan: changingPan ? numberProblem("pan", pan.first, pan.second, false) : null,
  };
  const shown = (field: NumberField) => {
    const problem = problems[field];
    return serverProblem[field] ?? (submitted && problem ? ts(NUMBER_FIELD_KEYS[field][problem]) : null);
  };

  const answered = (result: SaveResult) => {
    switch (result.outcome) {
      case "saved":
        save.reset();
        setAadhaar({ first: "", second: "" });
        setPan({ first: "", second: "" });
        setChangingAadhaar(false);
        setChangingPan(result.kyc.pan === null && !result.kyc.noPanForm60);
        setSubmitted(false);
        toast.success(t("saved"));
        onChanged();
        return;
      case "duplicate_aadhaar":
        setServerProblem({ aadhaar: t("outcome.duplicate") });
        return;
      case "duplicate_pan":
        setServerProblem({ pan: t("outcome.duplicate") });
        return;
      case "same_as_buyer":
        setServerProblem({ [result.field]: t("outcome.sameAsCoApplicant") });
        return;
      case "stale":
        setFailure({ text: t("outcome.stale"), reload: true });
        return;
      case "locked_verified":
        setFailure({ text: t("lockedVerified"), reload: true });
        return;
      case "rate_limited":
        setFailure({ text: t("outcome.rateLimited"), reload: false });
        return;
      case "no_customer":
        setFailure({ text: t("outcome.noCustomer"), reload: false });
    }
  };

  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    setServerProblem({});
    const first = (["aadhaar", "pan"] as const).find((field) => problems[field] !== null);
    if (first) {
      document.getElementById(fieldId(`${first}-${problems[first] === "mismatch" ? "second" : "first"}`))?.focus();
      return;
    }
    const changes: { address?: string | null; aadhaar?: string; pan?: { number: string } } = {};
    if (address.trim() !== (kyc.address ?? "")) changes.address = address.trim() || null;
    if (changingAadhaar && aadhaar.first.trim() !== "") changes.aadhaar = normalizeAadhaar(aadhaar.first);
    if (changingPan && pan.first.trim() !== "") changes.pan = { number: normalizePan(pan.first) };
    if (Object.keys(changes).length === 0) {
      setFailure({ text: ts("nothingChanged"), reload: false });
      return;
    }
    save.mutate(
      { siteId, expectedVersion: kyc.version, ...changes },
      { onSuccess: answered, onError: () => setFailure({ text: t("failedSave"), reload: false }) },
    );
  };

  return (
    <form
      noValidate
      autoComplete="off"
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor={fieldId("address")} required>
          {t("address")}
        </FieldLabel>
        <Textarea
          id={fieldId("address")}
          value={address}
          maxLength={ADDRESS_MAX_LENGTH}
          className="min-h-20"
          autoComplete="street-address"
          onChange={(event) => setAddress(event.target.value)}
          aria-describedby={fieldId("address-hint")}
        />
        <FieldDescription id={fieldId("address-hint")}>{t("addressHint")}</FieldDescription>
      </Field>

      <FieldSet>
        <FieldLegend>{ts("aadhaar.legend")}</FieldLegend>
        {kyc.aadhaar ? (
          <p className="tabular-nums text-heading">{ts("current", { masked: kyc.aadhaar.masked })}</p>
        ) : null}
        {changingAadhaar ? (
          <NumberPair
            field="aadhaar"
            idOf={fieldId}
            value={aadhaar}
            onChange={(next) => {
              setAadhaar(next);
              setServerProblem((current) => ({ ...current, aadhaar: undefined }));
            }}
            problem={shown("aadhaar")}
            mismatch={problems.aadhaar === "mismatch"}
            required
            onKeep={kyc.aadhaar ? () => setChangingAadhaar(false) : null}
          />
        ) : (
          <div>
            <Button type="button" variant="outline" onClick={() => setChangingAadhaar(true)}>
              {ts("aadhaar.change")}
            </Button>
          </div>
        )}
      </FieldSet>

      <FieldSet>
        <FieldLegend>{t("panOptional")}</FieldLegend>
        <FieldDescription>{t("panHint")}</FieldDescription>
        {kyc.pan ? <p className="tabular-nums text-heading">{ts("current", { masked: kyc.pan.masked })}</p> : null}
        {changingPan ? (
          <NumberPair
            field="pan"
            idOf={fieldId}
            value={pan}
            onChange={(next) => {
              setPan(next);
              setServerProblem((current) => ({ ...current, pan: undefined }));
            }}
            problem={shown("pan")}
            mismatch={problems.pan === "mismatch"}
            required={false}
            onKeep={kyc.pan ? () => setChangingPan(false) : null}
          />
        ) : kyc.pan ? (
          <div>
            <Button type="button" variant="outline" onClick={() => setChangingPan(true)}>
              {ts("pan.change")}
            </Button>
          </div>
        ) : null}
      </FieldSet>

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure.text}</AlertDescription>
          {failure.reload ? (
            <AlertAction>
              <Button type="button" variant="outline" size="sm" onClick={onChanged}>
                {t("outcome.reload")}
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}
      <div>
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}

function Consent({
  siteId,
  kyc,
  notice,
  onChanged,
}: {
  siteId: string;
  kyc: PersonKyc;
  notice: Mine["notice"];
  onChanged: () => void;
}) {
  const t = useTranslations("launch.mine");
  const tk = useTranslations("kyc");
  const trpc = useTRPC();
  const id = useId();
  const [agreed, setAgreed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const give = useMutation(trpc.kyc.consentMine.mutationOptions());

  if (kyc.consent) {
    return (
      <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
        <h3 id={`${id}-title`} className="text-base font-semibold text-heading">
          {t("consentTitle")}
        </h3>
        <p className="flex items-center gap-2 text-success-text">
          <CircleCheckIcon aria-hidden="true" className="size-5" />
          {t("consentGiven", { date: formatDate(kyc.consent.givenAt) })}
        </p>
      </section>
    );
  }
  const { contact } = notice;
  const answered = (result: ConsentResult) => {
    switch (result.outcome) {
      case "consent_recorded":
        toast.success(t("consentRecorded"));
        onChanged();
        return;
      case "already_consented":
        setFailure(t("alreadyConsented"));
        onChanged();
        return;
      case "notice_outdated":
        setFailure(t("noticeOutdated"));
        onChanged();
        return;
      case "privacy_contact_missing":
        setFailure(t("privacyContactMissing"));
        return;
      case "rate_limited":
        setFailure(t("outcome.rateLimited"));
        return;
      case "no_customer":
        setFailure(t("outcome.noCustomer"));
    }
  };
  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    if (!agreed) {
      document.getElementById(`${id}-agree`)?.focus();
      return;
    }
    give.mutate(
      { siteId, noticeVersion: notice.version, agreed: true },
      { onSuccess: answered, onError: () => setFailure(t("failedSave")) },
    );
  };
  const tickProblem = submitted && !agreed;

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <h3 id={`${id}-title`} className="text-base font-semibold text-heading">
        {t("consentTitle")}
      </h3>
      {contact ? (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-2 rounded-lg border bg-muted p-4">
            <p className="flex items-center gap-2 text-sm font-semibold text-heading">
              <ScrollTextIcon className="size-4" aria-hidden="true" />
              {t("noticeHeading", { version: notice.version })}
            </p>
            <p className="max-w-prose text-sm leading-relaxed text-foreground">
              {tk("notice.v1", {
                builder: notice.builderName,
                contactName: contact.name,
                contactMobile: formatPhone(contact.mobile),
                contactEmail: contact.email,
              })}
            </p>
          </div>
          <Field orientation="horizontal" data-invalid={tickProblem || undefined}>
            <Checkbox
              id={`${id}-agree`}
              checked={agreed}
              onCheckedChange={(checked) => setAgreed(checked === true)}
              aria-invalid={tickProblem || undefined}
              aria-describedby={tickProblem ? `${id}-agree-error` : undefined}
            />
            <FieldLabel htmlFor={`${id}-agree`}>{t("agree")}</FieldLabel>
          </Field>
          {tickProblem ? <FieldError id={`${id}-agree-error`}>{t("agreeRequired")}</FieldError> : null}
          {failure ? (
            <Alert variant="destructive" role="alert">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription>{failure}</AlertDescription>
            </Alert>
          ) : null}
          <div>
            <Button type="submit" loading={give.isPending}>
              {give.isPending ? t("giving") : t("giveConsent")}
            </Button>
          </div>
        </form>
      ) : (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{t("noContact")}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}
