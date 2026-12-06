"use client";

import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@site-saathi/ui/components/input-group";
import { caretAfter, groupPhone, normalizePhone } from "@site-saathi/ui/lib/form-values";
import { cn } from "@site-saathi/ui/lib/utils";
import * as React from "react";

const isDigit = (char: string) => char >= "0" && char <= "9";

type PhoneInputProps = Omit<React.ComponentProps<"input">, "value" | "onChange" | "type" | "defaultValue"> & {
  /** The national number as digits only, for example `9876543210`. */
  value: string;
  onValueChange: (digits: string) => void;
};

/**
 * Indian mobile number with a fixed `+91` prefix. Typing or pasting `+91 98765-43210`, `91…`, or
 * `0…` keeps the 10 digit national number, shown as `98765 43210`. Validate with `isValidMobile`
 * on blur and on submit.
 */
function PhoneInput({ value, onValueChange, className, ref, ...props }: PhoneInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const pendingCaret = React.useRef<number | null>(null);
  const display = groupPhone(value);

  React.useLayoutEffect(() => {
    if (pendingCaret.current !== null && inputRef.current === document.activeElement) {
      inputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    }
    pendingCaret.current = null;
  });

  return (
    <InputGroup className={className}>
      <InputGroupAddon>
        <InputGroupText className="font-semibold text-heading tabular-nums">+91</InputGroupText>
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
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        className={cn("tabular-nums")}
        value={display}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          const caret = event.currentTarget.selectionStart ?? raw.length;
          const rawDigits = raw.replace(/\D/g, "");
          const next = normalizePhone(raw);
          // Digits stripped from the front (+91, 91, 0) shift the caret left by that many.
          const stripped = Math.max(0, rawDigits.length - next.length);
          const digitsBefore = Math.max(0, raw.slice(0, caret).replace(/\D/g, "").length - stripped);
          pendingCaret.current = caretAfter(groupPhone(next), digitsBefore, isDigit);
          onValueChange(next);
        }}
        {...props}
      />
    </InputGroup>
  );
}

export { PhoneInput };
