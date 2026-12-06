"use client";

import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@site-saathi/ui/components/input-group";
import { caretAfter, groupRupees, paiseToRupees, rupeesToPaise, sanitizeRupees } from "@site-saathi/ui/lib/form-values";
import * as React from "react";

const isAmountChar = (char: string) => (char >= "0" && char <= "9") || char === ".";

type MoneyInputProps = Omit<React.ComponentProps<"input">, "value" | "onChange" | "type" | "defaultValue"> & {
  /** Whole paise; `null` is an empty field. */
  value: bigint | null;
  onValueChange: (paise: bigint | null) => void;
};

/**
 * Rupees typed with up to two decimals, grouped Indian style as you type (`1,25,000.5`). Paste
 * keeps the digits and one decimal point. Refuses amounts above ₹99,99,99,999.99. Emits whole
 * paise as a `bigint`, or `null` when empty.
 */
function MoneyInput({ value, onValueChange, className, ref, ...props }: MoneyInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const pendingCaret = React.useRef<number | null>(null);
  const [text, setText] = React.useState(() => paiseToRupees(value));
  const [prevValue, setPrevValue] = React.useState(value);

  // Follow a value set from outside (a reset, a prefill) without losing what is being typed.
  if (value !== prevValue) {
    setPrevValue(value);
    if (value !== rupeesToPaise(text)) {
      setText(paiseToRupees(value));
    }
  }

  React.useLayoutEffect(() => {
    if (pendingCaret.current !== null && inputRef.current === document.activeElement) {
      inputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    }
    pendingCaret.current = null;
  });

  return (
    <InputGroup className={className}>
      <InputGroupAddon>
        <InputGroupText className="font-semibold text-heading">₹</InputGroupText>
      </InputGroupAddon>
      <InputGroupInput
        ref={(node) => {
          inputRef.current = node;
          if (typeof ref === "function") {
            ref(node);
          } else if (ref) {
            ref.current = node;
          }
        }}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className="tabular-nums"
        value={groupRupees(text)}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          const next = sanitizeRupees(raw);
          if (next === null) {
            // Over the maximum: React restores the previous amount, since the state is unchanged.
            return;
          }
          const caret = event.currentTarget.selectionStart ?? raw.length;
          const significantBefore = [...raw.slice(0, caret)].filter(isAmountChar).length;
          pendingCaret.current = caretAfter(groupRupees(next), significantBefore, isAmountChar);
          setText(next);
          setPrevValue(rupeesToPaise(next));
          onValueChange(rupeesToPaise(next));
        }}
        {...props}
      />
    </InputGroup>
  );
}

export { MoneyInput };
