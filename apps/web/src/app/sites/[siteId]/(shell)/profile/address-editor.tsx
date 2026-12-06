"use client";

import {
  ADDRESS_LINE_MAX,
  ADDRESS_PART_MAX,
  addressReadOf,
  INDIAN_STATES,
  isIndianState,
  parseCoordinates,
  PIN_PATTERN,
  type CardValuesOf,
  type CoordinatesRead,
  type IndianState,
} from "@site-saathi/api/modules/sites/rules";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { toast } from "@site-saathi/ui/components/sonner";
import { cn } from "@site-saathi/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { CircleCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { LOCATION_READ_KEYS, STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";
import { useTRPC } from "@/utils/trpc";

import type { EditorProps } from "./details-editor";
import { focusFirst, TextField, useRefreshProfile, useSaveFailure } from "./edit-fields";
import { EditSurface } from "./edit-surface";
import type { SiteProfile } from "./profile-screen";

/** The state picker's value for "Not added". */
const NO_STATE = "none";

type Form = {
  line: string;
  locality: string;
  taluka: string;
  district: string;
  state: IndianState | null;
  pin: string;
  location: string;
};

type Errors = { pin?: string; location?: string };

function formOf(read: CardValuesOf<"address">): Form {
  return {
    line: read.line ?? "",
    locality: read.locality ?? "",
    taluka: read.taluka ?? "",
    district: read.district ?? "",
    state: isIndianState(read.state) ? read.state : null,
    pin: read.pin ?? "",
    location: read.lat !== null && read.lng !== null ? `${read.lat}, ${read.lng}` : "",
  };
}

const textOrNull = (text: string) => text.trim() || null;

/**
 * The Address and location sheet (spec 0012, AC-4, AC-5): every part optional, the state picked from the 36 by
 * name, and the location pasted as coordinates or a full Google Maps link. The browser reads the location when it
 * is pasted or the field is left, and says what it found; a short link or anything unreadable says what to paste.
 */
export function AddressEditor({ siteId, site, open, onOpenChange }: EditorProps & { site: SiteProfile["site"] }) {
  const t = useTranslations("siteProfile");
  const trpc = useTRPC();
  const refresh = useRefreshProfile();
  const failure = useSaveFailure();
  const id = useId();
  const [expected, setExpected] = useState(() => addressReadOf(site));
  const [form, setForm] = useState(() => formOf(expected));
  const [showRead, setShowRead] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation(trpc.sites.updateProfile.mutationOptions());
  const ids = { pin: `${id}-pin`, location: `${id}-location`, state: `${id}-state` };
  const read = parseCoordinates(form.location);

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const show = (next: Errors) => {
    setErrors(next);
    focusFirst([next.pin && ids.pin, next.location && ids.location]);
  };

  const submit = () => {
    setProblem(null);
    setShowRead(true);
    const pin = form.pin.trim();
    const next: Errors = {
      ...(pin === "" || PIN_PATTERN.test(pin) ? {} : { pin: t("address.pinInvalid") }),
      ...(read.kind === "found" || read.kind === "empty" ? {} : { location: t(LOCATION_READ_KEYS[read.kind]) }),
    };
    show(next);
    if (Object.keys(next).length > 0) return;

    save.mutate(
      {
        siteId,
        card: "address",
        expected,
        values: {
          line: textOrNull(form.line),
          locality: textOrNull(form.locality),
          taluka: textOrNull(form.taluka),
          district: textOrNull(form.district),
          state: form.state,
          pin: pin || null,
          lat: read.kind === "found" ? read.lat : null,
          lng: read.kind === "found" ? read.lng : null,
        },
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "saved") {
            toast.success(t("edit.saved", { card: t("address.title") }));
            refresh();
            onOpenChange(false);
          } else if (result.outcome === "stale" && result.current.card === "address") {
            setExpected(result.current.values);
            setForm(formOf(result.current.values));
            setErrors({});
            setProblem(t("edit.stale"));
            refresh();
          } else {
            // The address card has no other refusals; anything else means the screen is out of date.
            setProblem(t("edit.failed"));
            refresh();
          }
        },
        onError: (error) => {
          setProblem(failure(error));
          refresh();
        },
      },
    );
  };

  const stateName = (value: string) => (isIndianState(value) ? t(STATE_MESSAGE_KEYS[value]) : t("address.stateNone"));

  return (
    <EditSurface
      open={open}
      onOpenChange={onOpenChange}
      title={t("address.editTitle")}
      description={t("address.editDescription")}
      problem={problem}
      saving={save.isPending}
      onSubmit={submit}
    >
      <FieldGroup>
        <TextField
          id={`${id}-line`}
          label={t("address.line")}
          value={form.line}
          onChange={(line) => set({ line })}
          hint={t("edit.tooLong", { max: ADDRESS_LINE_MAX })}
          maxLength={ADDRESS_LINE_MAX}
          autoComplete="off"
        />
        <TextField
          id={`${id}-locality`}
          label={t("address.locality")}
          value={form.locality}
          onChange={(locality) => set({ locality })}
          maxLength={ADDRESS_PART_MAX}
          autoComplete="off"
        />
        <div className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2">
          <TextField
            id={`${id}-taluka`}
            label={t("address.taluka")}
            value={form.taluka}
            onChange={(taluka) => set({ taluka })}
            maxLength={ADDRESS_PART_MAX}
            autoComplete="off"
          />
          <TextField
            id={`${id}-district`}
            label={t("address.district")}
            value={form.district}
            onChange={(district) => set({ district })}
            maxLength={ADDRESS_PART_MAX}
            autoComplete="off"
          />
          <Field>
            <FieldLabel id={`${ids.state}-label`} htmlFor={ids.state}>
              {t("address.state")}
            </FieldLabel>
            <Select
              value={form.state ?? NO_STATE}
              onValueChange={(value) => set({ state: INDIAN_STATES.find((state) => state === value) ?? null })}
            >
              <SelectTrigger id={ids.state} aria-labelledby={`${ids.state}-label`} className="w-full">
                <SelectValue>{stateName}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_STATE}>{t("address.stateNone")}</SelectItem>
                {INDIAN_STATES.map((state) => (
                  <SelectItem key={state} value={state}>
                    {t(STATE_MESSAGE_KEYS[state])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <TextField
            id={ids.pin}
            label={t("address.pin")}
            value={form.pin}
            onChange={(pin) => set({ pin: pin.replace(/\D/g, "") })}
            hint={t("address.pinHint")}
            error={errors.pin}
            maxLength={6}
            inputMode="numeric"
            autoComplete="postal-code"
          />
        </div>
        <LocationField
          id={ids.location}
          value={form.location}
          read={showRead ? read : null}
          error={errors.location}
          onChange={(location) => {
            set({ location });
            setErrors({ ...errors, location: undefined });
          }}
          onTyping={() => setShowRead(false)}
          onRead={() => setShowRead(true)}
        />
      </FieldGroup>
    </EditSurface>
  );
}

/** The one location field (AC-5): what was pasted, and what it reads as once pasted or left. */
function LocationField({
  id,
  value,
  read,
  error,
  onChange,
  onTyping,
  onRead,
}: {
  id: string;
  value: string;
  read: CoordinatesRead | null;
  error: string | undefined;
  onChange: (value: string) => void;
  onTyping: () => void;
  onRead: () => void;
}) {
  const t = useTranslations("siteProfile");
  const problem =
    error ?? (read && read.kind !== "found" && read.kind !== "empty" ? t(LOCATION_READ_KEYS[read.kind]) : null);
  const describedBy = [`${id}-hint`, `${id}-read`, problem ? `${id}-error` : null].filter(Boolean).join(" ");
  return (
    <Field data-invalid={problem ? true : undefined}>
      <FieldLabel htmlFor={id}>{t("address.location")}</FieldLabel>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key.length === 1 || event.key === "Backspace" || event.key === "Delete") onTyping();
        }}
        onPaste={onRead}
        onBlur={onRead}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={problem ? true : undefined}
        aria-describedby={describedBy}
      />
      <FieldDescription id={`${id}-hint`}>{t("address.locationHint")}</FieldDescription>
      <p
        id={`${id}-read`}
        role="status"
        className={cn(
          "inline-flex items-center gap-1.5 text-sm font-semibold text-success-text",
          read?.kind !== "found" && "sr-only",
        )}
      >
        {read?.kind === "found" ? (
          <>
            <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0" />
            {t("address.locationFound", { lat: read.lat, lng: read.lng })}
          </>
        ) : null}
      </p>
      {problem ? <FieldError id={`${id}-error`}>{problem}</FieldError> : null}
    </Field>
  );
}
