"use client";

import {
  ADDRESS_MAX_LENGTH,
  isValidAadhaar,
  isValidPan,
  normalizeAadhaar,
  normalizePan,
  OCCUPATION_MAX_LENGTH,
} from "@site-saathi/api/modules/kyc/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Alert, AlertAction, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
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
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation } from "@tanstack/react-query";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { NUMBER_FIELD_KEYS } from "@/i18n/kyc-keys";
import { useTRPC } from "@/utils/trpc";

import type { PersonKyc } from "./kyc-section";
import { KycConsentForm, type BuilderSettingsHref } from "./kyc-consent";
import { NumberPair, numberProblem } from "./kyc-number-pair";
import { KycSlots } from "./kyc-slots";
import type { KycTarget } from "./kyc-target";
import { useRefreshKyc } from "./use-refresh-kyc";

type SaveInput = inferRouterInputs<AppRouter>["kyc"]["savePerson"];
type SaveResult = inferRouterOutputs<AppRouter>["kyc"]["savePerson"];
type Person = SaveInput["person"];
type NumberField = "aadhaar" | "pan";

/**
 * The person sheet (spec 0017, AC-1, AC-3, AC-4, AC-14): a buyer's address (it edits the customer's), occupation,
 * Aadhaar, and PAN or Form 60. A number is changed only by typing a new one twice; the masks never fill an input.
 * Server refusals show inline and keep what was typed.
 */
export function KycPersonSheet({
  siteId,
  target,
  person,
  kyc,
  builderSettingsHref,
  open,
  onOpenChange,
}: {
  siteId: string;
  target: KycTarget;
  person: Person;
  kyc: PersonKyc;
  builderSettingsHref: BuilderSettingsHref;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("kyc.sheet");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent closeLabel={t("close")} className="md:max-w-lg">
        <SheetHeader>
          <SheetTitle>{person === "buyer" ? t("titleBuyer") : t("titleCoApplicant")}</SheetTitle>
          <SheetDescription>{t("description")}</SheetDescription>
        </SheetHeader>
        <PersonForm
          siteId={siteId}
          target={target}
          person={person}
          kyc={kyc}
          builderSettingsHref={builderSettingsHref}
          onDone={() => onOpenChange(false)}
        />
      </SheetContent>
    </Sheet>
  );
}

function PersonForm({
  siteId,
  target,
  person,
  kyc,
  builderSettingsHref,
  onDone,
}: {
  siteId: string;
  target: KycTarget;
  person: Person;
  kyc: PersonKyc;
  builderSettingsHref: BuilderSettingsHref;
  onDone: () => void;
}) {
  const t = useTranslations("kyc.sheet");
  const tk = useTranslations("kyc");
  const trpc = useTRPC();
  const refreshKyc = useRefreshKyc(siteId, target);
  const id = useId();
  const isBuyer = person === "buyer";
  const [address, setAddress] = useState(kyc.address ?? "");
  const [occupation, setOccupation] = useState(kyc.occupation ?? "");
  const [changingAadhaar, setChangingAadhaar] = useState(kyc.aadhaar === null);
  const [aadhaar, setAadhaar] = useState({ first: "", second: "" });
  const [panChoice, setPanChoice] = useState<"pan" | "form60">(kyc.noPanForm60 ? "form60" : "pan");
  const [changingPan, setChangingPan] = useState(kyc.pan === null);
  const [pan, setPan] = useState({ first: "", second: "" });
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<{ text: string; reload: boolean } | null>(null);
  const [serverProblem, setServerProblem] = useState<Partial<Record<NumberField, string>>>({});
  // The typed numbers ride in the mutation's variables: `gcTime: 0` and a reset on success and on close drop them
  // from the cache as soon as the save is over (spec 0018, AC-19).
  const save = useMutation({ ...trpc.kyc.savePerson.mutationOptions(), gcTime: 0 });
  const { reset: resetSave } = save;
  useEffect(() => resetSave, [resetSave]);
  const close = () => {
    resetSave();
    onDone();
  };
  // AC-14: an upload takes no version but bumps it and returns the new one, so a later Save here stays current even
  // before the refetch lands.
  const [uploadedVersion, setUploadedVersion] = useState<number | null>(null);
  const version =
    uploadedVersion !== null && (kyc.version === null || uploadedVersion > kyc.version) ? uploadedVersion : kyc.version;

  // After Change opens the inputs, or a refusal names a field, focus moves there, set here by the handler.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(target)?.focus();
  });

  const fieldId = (name: string) => `${id}-${name}`;
  // A PAN is needed when one is being changed, or when Form 60 is being switched back to a PAN.
  const panRequired = panChoice === "pan" && changingPan && (kyc.pan !== null || kyc.noPanForm60);
  const problems = {
    aadhaar: changingAadhaar ? numberProblem("aadhaar", aadhaar.first, aadhaar.second, kyc.aadhaar !== null) : null,
    pan: panChoice === "pan" && changingPan ? numberProblem("pan", pan.first, pan.second, panRequired) : null,
  };
  const shown = (field: NumberField) => {
    const problem = problems[field];
    return serverProblem[field] ?? (submitted && problem ? t(NUMBER_FIELD_KEYS[field][problem]) : null);
  };

  const answered = (result: SaveResult) => {
    switch (result.outcome) {
      case "saved":
        setAadhaar({ first: "", second: "" });
        setPan({ first: "", second: "" });
        toast.success(t("saved"));
        void refreshKyc();
        close();
        return;
      case "stale":
        setFailure({ text: t("outcome.stale"), reload: true });
        return;
      case "duplicate_aadhaar":
      case "duplicate_pan": {
        const field: NumberField = result.outcome === "duplicate_aadhaar" ? "aadhaar" : "pan";
        const text =
          result.removed || result.mobileLast4 === null
            ? t("outcome.duplicateRemoved")
            : t("outcome.duplicateMobile", { last4: result.mobileLast4 });
        setServerProblem({ [field]: text });
        focusNext.current = fieldId(`${field}-first`);
        return;
      }
      case "same_as_buyer":
        setServerProblem({ [result.field]: isBuyer ? t("outcome.sameAsCoApplicant") : t("outcome.sameAsBuyer") });
        focusNext.current = fieldId(`${result.field}-first`);
        return;
      case "no_co_applicant":
        setFailure({ text: t("outcome.noCoApplicant"), reload: true });
    }
  };

  const submit = () => {
    setSubmitted(true);
    setFailure(null);
    setServerProblem({});
    const firstProblem = (["aadhaar", "pan"] as const).find((field) => problems[field] !== null);
    if (firstProblem) {
      const which = problems[firstProblem] === "mismatch" ? "second" : "first";
      document.getElementById(fieldId(`${firstProblem}-${which}`))?.focus();
      return;
    }
    const changes: Omit<SaveInput, "siteId" | "bookingId" | "registrationId" | "person" | "expectedVersion"> = {};
    if (isBuyer && address.trim() !== (kyc.address ?? "")) changes.address = address.trim() || null;
    if (occupation.trim() !== (kyc.occupation ?? "")) changes.occupation = occupation.trim() || null;
    if (changingAadhaar && aadhaar.first.trim() !== "") changes.aadhaar = normalizeAadhaar(aadhaar.first);
    if (panChoice === "form60" && !kyc.noPanForm60) changes.pan = { form60: true };
    if (panChoice === "pan" && changingPan && pan.first.trim() !== "")
      changes.pan = { number: normalizePan(pan.first) };
    if (Object.keys(changes).length === 0) {
      setFailure({ text: t("nothingChanged"), reload: false });
      return;
    }
    save.mutate(
      { siteId, ...target, person, expectedVersion: version, ...changes },
      {
        onSuccess: answered,
        // What was typed stays, so Retry sends the same save.
        onError: () => toast.error(t("failedSave"), { action: { label: t("retry"), onClick: submit } }),
      },
    );
  };

  const reload = () => {
    void refreshKyc();
    close();
  };

  return (
    <>
      <SheetBody className="pb-6">
        {kyc.consent === null ? (
          // AC-8: with no active consent, the sheet opens with the consent block first.
          <section aria-label={tk("consent.title")} className="mb-6 flex flex-col gap-3 border-b pb-6">
            <p className="text-sm font-semibold text-heading">{tk("consent.needed")}</p>
            <KycConsentForm
              siteId={siteId}
              target={target}
              person={person}
              builderSettingsHref={builderSettingsHref}
              onDone={() => undefined}
            />
          </section>
        ) : null}
        <form
          id={`${id}-form`}
          noValidate
          autoComplete="off"
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {failure ? (
            <Alert variant="destructive" role="alert">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription>{failure.text}</AlertDescription>
              {failure.reload ? (
                <AlertAction>
                  <Button type="button" variant="outline" size="sm" onClick={reload}>
                    {t("outcome.reload")}
                  </Button>
                </AlertAction>
              ) : null}
            </Alert>
          ) : null}

          {isBuyer ? (
            <Field>
              <FieldLabel htmlFor={fieldId("address")}>{t("address")}</FieldLabel>
              <Textarea
                id={fieldId("address")}
                value={address}
                maxLength={ADDRESS_MAX_LENGTH}
                className="min-h-20"
                autoComplete="street-address"
                onChange={(event) => setAddress(event.target.value)}
                aria-describedby={`${fieldId("address")}-hint`}
              />
              <FieldDescription id={`${fieldId("address")}-hint`}>{t("addressHint")}</FieldDescription>
            </Field>
          ) : null}

          <Field>
            <FieldLabel htmlFor={fieldId("occupation")}>{t("occupation")}</FieldLabel>
            <Input
              id={fieldId("occupation")}
              value={occupation}
              maxLength={OCCUPATION_MAX_LENGTH}
              onChange={(event) => setOccupation(event.target.value)}
              aria-describedby={`${fieldId("occupation")}-hint`}
            />
            <FieldDescription id={`${fieldId("occupation")}-hint`}>{t("occupationHint")}</FieldDescription>
          </Field>

          <FieldSet>
            <FieldLegend>{t("aadhaar.legend")}</FieldLegend>
            {kyc.aadhaar ? (
              <p className="tabular-nums text-heading">{t("current", { masked: kyc.aadhaar.masked })}</p>
            ) : (
              <p className="text-sm text-muted-foreground">{t("aadhaar.none")}</p>
            )}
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
                required={kyc.aadhaar !== null}
                onKeep={
                  kyc.aadhaar
                    ? () => {
                        setChangingAadhaar(false);
                        setAadhaar({ first: "", second: "" });
                      }
                    : null
                }
              />
            ) : (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    focusNext.current = fieldId("aadhaar-first");
                    setChangingAadhaar(true);
                  }}
                >
                  {t("aadhaar.change")}
                </Button>
              </div>
            )}
          </FieldSet>

          <FieldSet>
            <FieldLegend id={`${id}-pan-legend`}>{t("pan.legend")}</FieldLegend>
            <RadioGroup
              aria-labelledby={`${id}-pan-legend`}
              value={panChoice}
              onValueChange={(value) => {
                setPanChoice(value as "pan" | "form60");
                setServerProblem({});
              }}
            >
              <Field orientation="horizontal">
                <RadioGroupItem id={fieldId("choice-pan")} value="pan" />
                <FieldLabel htmlFor={fieldId("choice-pan")}>{t("pan.hasPan")}</FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <RadioGroupItem
                  id={fieldId("choice-form60")}
                  value="form60"
                  aria-describedby={`${fieldId("choice-form60")}-hint`}
                />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor={fieldId("choice-form60")}>{t("pan.form60")}</FieldLabel>
                  <FieldDescription id={`${fieldId("choice-form60")}-hint`}>{t("pan.form60Hint")}</FieldDescription>
                </div>
              </Field>
            </RadioGroup>
            {panChoice === "pan" ? (
              <>
                {kyc.pan ? (
                  <p className="tabular-nums text-heading">{t("current", { masked: kyc.pan.masked })}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">{t("pan.none")}</p>
                )}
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
                    required={panRequired}
                    onKeep={
                      kyc.pan
                        ? () => {
                            setChangingPan(false);
                            setPan({ first: "", second: "" });
                          }
                        : null
                    }
                  />
                ) : (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        focusNext.current = fieldId("pan-first");
                        setChangingPan(true);
                      }}
                    >
                      {t("pan.change")}
                    </Button>
                  </div>
                )}
              </>
            ) : null}
          </FieldSet>
        </form>
        {"bookingId" in target ? (
          <KycSlots
            siteId={siteId}
            target={{ bookingId: target.bookingId, person }}
            kyc={kyc}
            onUploaded={(uploaded) => {
              setUploadedVersion(uploaded.version);
              void refreshKyc();
            }}
          />
        ) : (
          // Spec 0018, AC-11: a registration takes the basics only; photos come at booking.
          <p className="mt-6 border-t pt-6 text-sm text-muted-foreground">{t("photosAtBooking")}</p>
        )}
      </SheetBody>
      <SheetFooter>
        <Button type="button" variant="outline" onClick={close}>
          {t("cancel")}
        </Button>
        <Button type="submit" form={`${id}-form`} loading={save.isPending}>
          {save.isPending ? t("saving") : t("save")}
        </Button>
      </SheetFooter>
    </>
  );
}
