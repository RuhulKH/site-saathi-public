"use client";

import { InputOTP, InputOTPGroup, InputOTPSlot } from "@site-saathi/ui/components/input-otp";
import { REGEXP_ONLY_DIGITS } from "input-otp";
import * as React from "react";

type OtpInputProps = Omit<
  React.ComponentProps<typeof InputOTP>,
  "maxLength" | "value" | "onChange" | "pattern" | "render" | "children"
> & {
  value: string;
  onValueChange: (code: string) => void;
};

/**
 * A 6 digit one time code: numeric keypad, the browser's SMS autofill (`one-time-code`), and a
 * paste fills every box. The resend timer belongs to sign in (#14).
 */
function OtpInput({ value, onValueChange, ...props }: OtpInputProps) {
  const invalid = props["aria-invalid"] === true || props["aria-invalid"] === "true";
  return (
    <InputOTP
      maxLength={6}
      value={value}
      onChange={onValueChange}
      pattern={REGEXP_ONLY_DIGITS}
      inputMode="numeric"
      autoComplete="one-time-code"
      {...props}
    >
      <InputOTPGroup>
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <InputOTPSlot key={index} index={index} aria-invalid={invalid || undefined} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
}

export { OtpInput };
