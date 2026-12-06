"use client";

import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@site-saathi/ui/components/input-group";
import { useState } from "react";

/** Up to six whole digits (₹1,000 crore is 1,00,000 lakh), one point, and two decimals (spec 0010, AC-10). */
const LAKH_TEXT = /^\d{0,6}(\.\d{0,2})?$/;

/** What a typed limit means: a number of lakh, or null while it is empty (or only a point). */
export function lakhOfText(text: string): number | null {
  return text === "" || text === "." ? null : Number(text);
}

type LakhInputProps = Omit<React.ComponentProps<"input">, "value" | "onChange" | "type" | "defaultValue"> & {
  /** In ₹ lakh; null is an empty field. */
  value: number | null;
  onValueChange: (lakh: number | null) => void;
  /** The word after the field, `lakh`. */
  unit: string;
};

/**
 * A price limit typed in ₹ lakh with up to two decimals (`12.5`), between a rupee sign and the unit.
 * Anything else typed is refused, keeping the last good text, so a half typed `12.` stays as it is.
 */
export function LakhInput({ value, onValueChange, unit, className, ...props }: LakhInputProps) {
  const [text, setText] = useState(() => (value === null ? "" : String(value)));
  const [prevValue, setPrevValue] = useState(value);

  // Follow a value set from outside (Clear filters, the other copy of the filters) without losing what is typed.
  if (value !== prevValue) {
    setPrevValue(value);
    if (value !== lakhOfText(text)) setText(value === null ? "" : String(value));
  }

  return (
    <InputGroup className={className}>
      <InputGroupAddon>
        <InputGroupText className="font-semibold text-heading">₹</InputGroupText>
      </InputGroupAddon>
      <InputGroupInput
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className="tabular-nums"
        value={text}
        onChange={(event) => {
          const next = event.currentTarget.value.trim();
          if (!LAKH_TEXT.test(next)) return;
          setText(next);
          setPrevValue(lakhOfText(next));
          onValueChange(lakhOfText(next));
        }}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>{unit}</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}
