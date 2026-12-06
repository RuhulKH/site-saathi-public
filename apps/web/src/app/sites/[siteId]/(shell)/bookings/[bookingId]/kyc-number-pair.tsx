"use client";

import { isValidAadhaar, isValidPan, normalizeAadhaar, normalizePan } from "@site-saathi/api/modules/kyc/rules";
import { Button } from "@site-saathi/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { useTranslations } from "next-intl";

import { NUMBER_FIELD_KEYS } from "@/i18n/kyc-keys";

// The double entry of an Aadhaar or PAN (spec 0017, AC-1), shared by the person sheet and a customer's own KYC form
// (spec 0018, AC-9).

type NumberField = "aadhaar" | "pan";

const describedBy = (...ids: (string | null | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

/** What is wrong with a typed number and its second entry, or null. */
export function numberProblem(
  field: NumberField,
  first: string,
  second: string,
  required: boolean,
): "required" | "invalid" | "mismatch" | null {
  if (first.trim() === "" && second.trim() === "") return required ? "required" : null;
  const valid = field === "aadhaar" ? isValidAadhaar(first) : isValidPan(first);
  if (!valid) return "invalid";
  const same =
    field === "aadhaar"
      ? normalizeAadhaar(first) === normalizeAadhaar(second)
      : normalizePan(first) === normalizePan(second);
  return same ? null : "mismatch";
}

/** A number typed twice (AC-1): the API takes one value, the screen checks the two match first. */
export function NumberPair({
  field,
  idOf,
  value,
  onChange,
  problem,
  mismatch,
  required,
  onKeep,
}: {
  field: NumberField;
  idOf: (name: string) => string;
  value: { first: string; second: string };
  onChange: (next: { first: string; second: string }) => void;
  problem: string | null;
  mismatch: boolean;
  required: boolean;
  onKeep: (() => void) | null;
}) {
  const t = useTranslations("kyc.sheet");
  const words = NUMBER_FIELD_KEYS[field];
  const firstId = idOf(`${field}-first`);
  const secondId = idOf(`${field}-second`);
  const onFirst = problem !== null && !mismatch;
  const onSecond = problem !== null && mismatch;
  const common = {
    autoComplete: "off",
    spellCheck: false,
    ...(field === "aadhaar"
      ? { inputMode: "numeric" as const, maxLength: 14 }
      : { autoCapitalize: "characters", maxLength: 10, className: "uppercase" }),
  };
  return (
    <div className="flex flex-col gap-4">
      <Field data-invalid={onFirst || undefined}>
        <FieldLabel htmlFor={firstId} required={required}>
          {t(words.number)}
        </FieldLabel>
        <Input
          id={firstId}
          {...common}
          value={value.first}
          required={required}
          onChange={(event) => onChange({ ...value, first: event.target.value })}
          aria-invalid={onFirst || undefined}
          aria-describedby={describedBy(`${firstId}-hint`, onFirst && `${firstId}-error`)}
        />
        <FieldDescription id={`${firstId}-hint`}>{t(words.hint)}</FieldDescription>
        {onFirst ? <FieldError id={`${firstId}-error`}>{problem}</FieldError> : null}
      </Field>
      <Field data-invalid={onSecond || undefined}>
        <FieldLabel htmlFor={secondId} required={required}>
          {t(words.again)}
        </FieldLabel>
        <Input
          id={secondId}
          {...common}
          value={value.second}
          required={required}
          onChange={(event) => onChange({ ...value, second: event.target.value })}
          aria-invalid={onSecond || undefined}
          aria-describedby={describedBy(`${secondId}-hint`, onSecond && `${secondId}-error`)}
        />
        <FieldDescription id={`${secondId}-hint`}>{t(words.againHint)}</FieldDescription>
        {onSecond ? <FieldError id={`${secondId}-error`}>{problem}</FieldError> : null}
      </Field>
      {onKeep ? (
        <div>
          <Button type="button" variant="ghost" onClick={onKeep}>
            {t(words.keep)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
