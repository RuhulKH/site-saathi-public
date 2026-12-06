import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { OtpInput } from "./otp-input";

function CodeField({ onValueChange = () => {} }: { onValueChange?: (code: string) => void }) {
  const [value, setValue] = React.useState("");
  return (
    <OtpInput
      aria-label="One time code"
      value={value}
      onValueChange={(code) => {
        setValue(code);
        onValueChange(code);
      }}
    />
  );
}

describe("OtpInput", () => {
  it("asks for six digits with the numeric keypad and SMS autofill", () => {
    render(<CodeField />);

    const input = screen.getByLabelText("One time code");
    expect(input).toHaveAttribute("maxlength", "6");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
  });

  it("emits the code as digits are typed", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<CodeField onValueChange={onValueChange} />);

    await user.click(screen.getByLabelText("One time code"));
    await user.keyboard("123456");

    expect(onValueChange).toHaveBeenLastCalledWith("123456");
    expect(screen.getByLabelText("One time code")).toHaveValue("123456");
  });

  it("refuses letters", async () => {
    const user = userEvent.setup();
    render(<CodeField />);

    await user.click(screen.getByLabelText("One time code"));
    await user.keyboard("12a");

    expect(screen.getByLabelText("One time code")).toHaveValue("12");
  });

  it("fills every box from a pasted code", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { container } = render(<CodeField onValueChange={onValueChange} />);

    await user.click(screen.getByLabelText("One time code"));
    await user.paste("654321");

    expect(onValueChange).toHaveBeenLastCalledWith("654321");
    const slots = [...container.querySelectorAll('[data-slot="input-otp-slot"]')].map((slot) => slot.textContent);
    expect(slots).toEqual(["6", "5", "4", "3", "2", "1"]);
  });

  it("stops at six digits", async () => {
    const user = userEvent.setup();
    render(<CodeField />);

    await user.click(screen.getByLabelText("One time code"));
    await user.keyboard("12345678");

    expect(screen.getByLabelText("One time code")).toHaveValue("123456");
  });
});
