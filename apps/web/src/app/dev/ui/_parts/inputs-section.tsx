"use client";

import { formatDate } from "@site-saathi/i18n/format";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import { DateInput } from "@site-saathi/ui/components/date-input";
import { Field, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { OtpInput } from "@site-saathi/ui/components/otp-input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { RadioGroup, RadioGroupItem } from "@site-saathi/ui/components/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { Switch } from "@site-saathi/ui/components/switch";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { GallerySection } from "./gallery-section";
import { type PreviewState, previewState, StateMatrix } from "./state-matrix";

const ROWS = ["input", "textarea", "select", "checkbox", "radio", "switch", "phone", "otp", "money", "date"] as const;
const STATES = ["empty", "filled", "focus", "disabled", "error"] as const;
type Row = (typeof ROWS)[number];
type State = (typeof STATES)[number];

const ROW_KEYS = {
  input: { label: "rows.input", error: "errors.input" },
  textarea: { label: "rows.textarea", error: "errors.textarea" },
  select: { label: "rows.select", error: "errors.select" },
  checkbox: { label: "rows.checkbox", error: "errors.checkbox" },
  radio: { label: "rows.radio", error: "errors.radio" },
  switch: { label: "rows.switch", error: "errors.switch" },
  phone: { label: "rows.phone", error: "errors.phone" },
  otp: { label: "rows.otp", error: "errors.otp" },
  money: { label: "rows.money", error: "errors.money" },
  date: { label: "rows.date", error: "errors.date" },
} as const;

const FACING_KEYS = { east: "facings.east", north: "facings.north" } as const;

const STATE_KEYS = {
  empty: "states.empty",
  filled: "states.filled",
  focus: "states.focus",
  disabled: "states.disabled",
  error: "states.error",
} as const;

function InputCell({ row, state }: { row: Row; state: State }) {
  const t = useTranslations("dev.inputs");
  const id = `matrix-${row}-${state}`;
  const filled = state === "filled" || state === "focus" || state === "disabled";
  const invalid = state === "error";
  const disabled = state === "disabled";
  const pinned = previewState(state === "focus" ? "focus" : ("default" as PreviewState));
  const aria = {
    "aria-invalid": invalid || undefined,
    "aria-describedby": invalid ? `${id}-error` : undefined,
  };

  const [text, setText] = useState(filled ? t("filled.input") : "");
  const [note, setNote] = useState(filled ? t("filled.textarea") : "");
  const [plan, setPlan] = useState<string | null>(filled ? "installments" : null);
  const [checked, setChecked] = useState(filled);
  const [facing, setFacing] = useState(filled ? "east" : "");
  const [phone, setPhone] = useState(filled ? "9876543210" : "");
  const [otp, setOtp] = useState(filled ? "482913" : "");
  const [money, setMoney] = useState<bigint | null>(filled ? 1_25_000_50n : null);
  const [date, setDate] = useState<string | null>(filled ? "2026-10-24" : null);

  const error = invalid ? <FieldError id={`${id}-error`}>{t(ROW_KEYS[row].error)}</FieldError> : null;
  const label = t(ROW_KEYS[row].label);

  if (row === "checkbox" || row === "switch") {
    const Control = row === "checkbox" ? Checkbox : Switch;
    return (
      <Field data-invalid={invalid || undefined}>
        <Field orientation="horizontal">
          <Control id={id} checked={checked} onCheckedChange={setChecked} disabled={disabled} {...pinned} {...aria} />
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
        </Field>
        {error}
      </Field>
    );
  }

  if (row === "radio") {
    return (
      <Field data-invalid={invalid || undefined}>
        <FieldLabel id={`${id}-label`}>{label}</FieldLabel>
        <RadioGroup
          aria-labelledby={`${id}-label`}
          value={facing}
          onValueChange={(value) => setFacing(String(value))}
          disabled={disabled}
          {...aria}
        >
          {(["east", "north"] as const).map((value, index) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem id={`${id}-${value}`} value={value} {...(index === 0 ? pinned : {})} />
              <FieldLabel htmlFor={`${id}-${value}`}>{t(FACING_KEYS[value])}</FieldLabel>
            </Field>
          ))}
        </RadioGroup>
        {error}
      </Field>
    );
  }

  let control: React.ReactNode;
  switch (row) {
    case "input":
      control = (
        <Input
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={disabled}
          {...pinned}
          {...aria}
        />
      );
      break;
    case "textarea":
      control = (
        <Textarea
          id={id}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          disabled={disabled}
          {...pinned}
          {...aria}
        />
      );
      break;
    case "select":
      control = (
        <Select value={plan} onValueChange={(value) => setPlan(value as string | null)} disabled={disabled}>
          <SelectTrigger id={id} className="w-full" {...pinned} {...aria}>
            <SelectValue placeholder={t("placeholders.select")}>
              {(value: string | null) =>
                value === "full"
                  ? t("plans.full")
                  : value === "installments"
                    ? t("plans.installments")
                    : t("placeholders.select")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="full">{t("plans.full")}</SelectItem>
            <SelectItem value="installments">{t("plans.installments")}</SelectItem>
          </SelectContent>
        </Select>
      );
      break;
    case "phone":
      control = <PhoneInput id={id} value={phone} onValueChange={setPhone} disabled={disabled} {...pinned} {...aria} />;
      break;
    case "otp":
      control = (
        <div {...pinned}>
          <OtpInput id={id} value={otp} onValueChange={setOtp} disabled={disabled} {...aria} />
        </div>
      );
      break;
    case "money":
      control = <MoneyInput id={id} value={money} onValueChange={setMoney} disabled={disabled} {...pinned} {...aria} />;
      break;
    case "date":
      control = (
        <DateInput
          id={id}
          labelId={`${id}-label`}
          value={date}
          onValueChange={setDate}
          placeholder={t("placeholders.date")}
          formatValue={formatDate}
          disabled={disabled}
          {...pinned}
          {...aria}
        />
      );
      break;
  }

  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        {label}
      </FieldLabel>
      {control}
      {error}
    </Field>
  );
}

export function InputsSection() {
  const t = useTranslations("dev.inputs");
  const g = useTranslations("dev.gallery");

  return (
    <GallerySection id="inputs" title={g("sections.inputs")}>
      <StateMatrix
        rows={ROWS}
        states={STATES}
        rowLabel={(row) => t(ROW_KEYS[row].label)}
        stateLabel={(state) => g(STATE_KEYS[state])}
        layout="cards"
        render={(row, state) => <InputCell row={row} state={state} />}
      />
    </GallerySection>
  );
}
