"use client";

import {
  BROKER_HOLD_CAP_RANGE,
  HOLD_MINUTES_RANGE,
  TOKEN_HOLD_MINUTES_RANGE,
  TOKEN_PAISE_RANGE,
} from "@site-saathi/api/modules/bookings/rules";
import { formatMoney } from "@site-saathi/i18n/format";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { FieldError, FieldGroup, FieldLegend, FieldSet } from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import { PencilIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useHoldLengthText } from "@/components/domain/time-left";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import type { EditorProps } from "./details-editor";
import { focusFirst, TextField, useRefreshProfile } from "./edit-fields";
import { EditSurface } from "./edit-surface";
import type { SiteProfile } from "./profile-screen";

type HoldRules = SiteProfile["holdRules"];

/** One labelled value on the card. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 py-2 sm:grid-cols-[12rem_1fr] sm:gap-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-heading">{children}</dd>
    </div>
  );
}

/**
 * The Holds and tokens card (spec 0016, AC-11): how long a hold lasts, with a token and without, the token, and the
 * broker hold cap. Everyone who opens Site profile reads it; a builder admin edits it on any status but Closed.
 */
export function HoldsCard({ rules, onEdit }: { rules: HoldRules; onEdit: (() => void) | undefined }) {
  const t = useTranslations("siteProfile.holds");
  const tEdit = useTranslations("siteProfile.edit");
  const lengthText = useHoldLengthText();

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("title")}</h2>
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
        {onEdit ? (
          <CardAction>
            <Button variant="outline" size="sm" onClick={onEdit}>
              <PencilIcon data-icon="inline-start" aria-hidden="true" />
              {tEdit("button")} <span className="sr-only">{t("title")}</span>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col divide-y divide-border">
          <Fact label={t("holdLength")}>{lengthText(rules.holdMinutes)}</Fact>
          <Fact label={t("tokenHoldLength")}>{lengthText(rules.tokenHoldMinutes)}</Fact>
          <Fact label={t("tokenAmount")}>
            {rules.tokenPaise === null ? (
              <span className="text-muted-foreground">{t("noTokens")}</span>
            ) : (
              <span className="tabular-nums">{formatMoney(rules.tokenPaise)}</span>
            )}
          </Fact>
          <Fact label={t("brokerCap")}>{t("brokerCapValue", { count: rules.brokerHoldCap })}</Fact>
        </dl>
      </CardContent>
    </Card>
  );
}

type Form = {
  holdHours: string;
  holdMinutes: string;
  tokenHours: string;
  tokenMinutes: string;
  tokenRupees: string;
  brokerCap: string;
};

type Errors = { hold?: string; token?: string; tokenRupees?: string; brokerCap?: string };

function formOf(rules: HoldRules): Form {
  return {
    holdHours: String(Math.floor(rules.holdMinutes / 60)),
    holdMinutes: String(rules.holdMinutes % 60),
    tokenHours: String(Math.floor(rules.tokenHoldMinutes / 60)),
    tokenMinutes: String(rules.tokenHoldMinutes % 60),
    tokenRupees: rules.tokenPaise === null ? "" : String(rules.tokenPaise / 100n),
    brokerCap: String(rules.brokerHoldCap),
  };
}

/** Whole digits only, else null; an empty part counts as 0 where allowed. */
const wholeOf = (text: string, emptyIs: number | null = 0): number | null => {
  const trimmed = text.trim();
  if (trimmed === "") return emptyIs;
  return /^\d{1,6}$/.test(trimmed) ? Number(trimmed) : null;
};

/**
 * The Holds and tokens sheet (spec 0016, AC-11): the two lengths as hours and minutes, the token in whole rupees
 * (empty for No tokens), and the broker cap, checked against the same ranges the server and the site CHECKs hold.
 */
export function HoldsEditor({ siteId, rules, open, onOpenChange }: EditorProps & { rules: HoldRules }) {
  const t = useTranslations("siteProfile.holds");
  const tEdit = useTranslations("siteProfile");
  const trpc = useTRPC();
  const refresh = useRefreshProfile();
  const id = useId();
  const lengthText = useHoldLengthText();
  const [form, setForm] = useState(() => formOf(rules));
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation(trpc.sites.setHoldRules.mutationOptions());
  const ids = {
    hold: `${id}-hold-hours`,
    token: `${id}-token-hours`,
    tokenRupees: `${id}-token-rupees`,
    brokerCap: `${id}-broker-cap`,
  };

  const submit = () => {
    setProblem(null);
    const holdParts = [wholeOf(form.holdHours), wholeOf(form.holdMinutes)];
    const tokenParts = [wholeOf(form.tokenHours), wholeOf(form.tokenMinutes)];
    const holdMinutes = holdParts.includes(null) ? null : (holdParts[0] ?? 0) * 60 + (holdParts[1] ?? 0);
    const tokenHoldMinutes = tokenParts.includes(null) ? null : (tokenParts[0] ?? 0) * 60 + (tokenParts[1] ?? 0);
    const rupees = form.tokenRupees.trim().replace(/,/g, "");
    const tokenPaise = rupees === "" ? null : /^\d{1,11}$/.test(rupees) ? BigInt(rupees) * 100n : undefined;
    const brokerCap = wholeOf(form.brokerCap, null);

    const holdOk =
      holdMinutes !== null && holdMinutes >= HOLD_MINUTES_RANGE.min && holdMinutes <= HOLD_MINUTES_RANGE.max;
    const tokenInRange =
      tokenHoldMinutes !== null &&
      tokenHoldMinutes >= TOKEN_HOLD_MINUTES_RANGE.min &&
      tokenHoldMinutes <= TOKEN_HOLD_MINUTES_RANGE.max;
    const next: Errors = {
      ...(holdOk
        ? {}
        : {
            hold: t("errors.holdRange", {
              min: lengthText(HOLD_MINUTES_RANGE.min),
              max: lengthText(HOLD_MINUTES_RANGE.max),
            }),
          }),
      ...(!tokenInRange
        ? {
            token: t("errors.tokenHoldRange", {
              min: lengthText(TOKEN_HOLD_MINUTES_RANGE.min),
              max: lengthText(TOKEN_HOLD_MINUTES_RANGE.max),
            }),
          }
        : holdOk && tokenHoldMinutes < holdMinutes
          ? { token: t("errors.tokenHoldShorter") }
          : {}),
      ...(tokenPaise === undefined ||
      (tokenPaise !== null && (tokenPaise < TOKEN_PAISE_RANGE.min || tokenPaise > TOKEN_PAISE_RANGE.max))
        ? { tokenRupees: t("errors.tokenAmount") }
        : {}),
      ...(brokerCap !== null && brokerCap >= BROKER_HOLD_CAP_RANGE.min && brokerCap <= BROKER_HOLD_CAP_RANGE.max
        ? {}
        : { brokerCap: t("errors.brokerCap", { min: BROKER_HOLD_CAP_RANGE.min, max: BROKER_HOLD_CAP_RANGE.max }) }),
    };
    setErrors(next);
    focusFirst([
      next.hold && ids.hold,
      next.token && ids.token,
      next.tokenRupees && ids.tokenRupees,
      next.brokerCap && ids.brokerCap,
    ]);
    if (Object.keys(next).length > 0 || holdMinutes === null || tokenHoldMinutes === null || brokerCap === null) return;
    if (tokenPaise === undefined) return;

    save.mutate(
      { siteId, holdMinutes, tokenHoldMinutes, tokenPaise, brokerHoldCap: brokerCap },
      {
        onSuccess: () => {
          toast.success(tEdit("edit.saved", { card: t("title") }));
          refresh();
          onOpenChange(false);
        },
        onError: (error) => {
          setProblem(isSiteClosed(error) ? t("closed") : tEdit("edit.failed"));
          refresh();
        },
      },
    );
  };

  const lengthFields = (which: "hold" | "token", legend: string, hint: string, error: string | undefined) => {
    const hours = which === "hold" ? "holdHours" : "tokenHours";
    const minutes = which === "hold" ? "holdMinutes" : "tokenMinutes";
    return (
      <FieldSet data-invalid={error ? true : undefined}>
        <FieldLegend variant="label">{legend}</FieldLegend>
        <p id={`${id}-${which}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
        <div className="grid grid-cols-2 gap-3 sm:max-w-sm">
          <TextField
            id={`${id}-${which}-hours`}
            label={t("hours")}
            value={form[hours]}
            onChange={(value) => setForm({ ...form, [hours]: value })}
            inputMode="numeric"
            autoComplete="off"
            aria-describedby={`${id}-${which}-hint${error ? ` ${id}-${which}-error` : ""}`}
            aria-invalid={error ? true : undefined}
          />
          <TextField
            id={`${id}-${which}-minutes`}
            label={t("minutes")}
            value={form[minutes]}
            onChange={(value) => setForm({ ...form, [minutes]: value })}
            inputMode="numeric"
            autoComplete="off"
            aria-describedby={`${id}-${which}-hint${error ? ` ${id}-${which}-error` : ""}`}
            aria-invalid={error ? true : undefined}
          />
        </div>
        {error ? <FieldError id={`${id}-${which}-error`}>{error}</FieldError> : null}
      </FieldSet>
    );
  };

  return (
    <EditSurface
      open={open}
      onOpenChange={onOpenChange}
      title={t("editTitle")}
      description={t("editDescription")}
      problem={problem}
      saving={save.isPending}
      onSubmit={submit}
    >
      <FieldGroup>
        {lengthFields("hold", t("holdLength"), t("holdLengthHint"), errors.hold)}
        {lengthFields("token", t("tokenHoldLength"), t("tokenHoldLengthHint"), errors.token)}
        <TextField
          id={ids.tokenRupees}
          label={t("tokenAmountLabel")}
          value={form.tokenRupees}
          onChange={(tokenRupees) => setForm({ ...form, tokenRupees })}
          hint={t("tokenAmountHint")}
          error={errors.tokenRupees}
          inputMode="numeric"
          autoComplete="off"
          className="sm:max-w-xs"
        />
        <TextField
          id={ids.brokerCap}
          label={t("brokerCap")}
          value={form.brokerCap}
          onChange={(brokerCap) => setForm({ ...form, brokerCap })}
          hint={t("brokerCapHint")}
          error={errors.brokerCap}
          inputMode="numeric"
          autoComplete="off"
          className="sm:max-w-xs"
        />
      </FieldGroup>
    </EditSurface>
  );
}
