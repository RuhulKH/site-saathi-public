import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { MoneyInput } from "./money-input";

/** A form field that owns the value, as the app's forms do. */
function AmountField({
  initial = null,
  onValueChange = () => {},
}: {
  initial?: bigint | null;
  onValueChange?: (paise: bigint | null) => void;
}) {
  const [value, setValue] = React.useState<bigint | null>(initial);
  return (
    <>
      <label htmlFor="amount">Booking amount</label>
      <MoneyInput
        id="amount"
        value={value}
        onValueChange={(paise) => {
          setValue(paise);
          onValueChange(paise);
        }}
      />
      <button type="button" onClick={() => setValue(null)}>
        Reset
      </button>
    </>
  );
}

describe("MoneyInput", () => {
  it("is labelled, shows the rupee sign, and opens the decimal keypad", () => {
    render(<AmountField />);

    const input = screen.getByLabelText("Booking amount");
    expect(input).toHaveAttribute("inputmode", "decimal");
    expect(screen.getByText("₹")).toBeInTheDocument();
  });

  it("groups rupees the Indian way as you type and emits whole paise", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<AmountField onValueChange={onValueChange} />);

    await user.type(screen.getByLabelText("Booking amount"), "125000.5");

    expect(screen.getByLabelText("Booking amount")).toHaveValue("1,25,000.5");
    expect(onValueChange).toHaveBeenLastCalledWith(12500050n);
  });

  // covers: AC-8
  it("keeps the digits and one decimal point from a pasted amount", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<AmountField onValueChange={onValueChange} />);

    await user.click(screen.getByLabelText("Booking amount"));
    await user.paste("₹1,25,000.5");

    expect(screen.getByLabelText("Booking amount")).toHaveValue("1,25,000.5");
    expect(onValueChange).toHaveBeenLastCalledWith(12500050n);
  });

  it("stops at two decimals", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<AmountField onValueChange={onValueChange} />);

    await user.type(screen.getByLabelText("Booking amount"), "1200.555");

    expect(screen.getByLabelText("Booking amount")).toHaveValue("1,200.55");
    expect(onValueChange).toHaveBeenLastCalledWith(120055n);
  });

  it("emits null when the field is cleared", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<AmountField initial={50000n} onValueChange={onValueChange} />);

    await user.clear(screen.getByLabelText("Booking amount"));

    expect(screen.getByLabelText("Booking amount")).toHaveValue("");
    expect(onValueChange).toHaveBeenLastCalledWith(null);
  });

  it("ignores letters", async () => {
    const user = userEvent.setup();
    render(<AmountField />);

    await user.type(screen.getByLabelText("Booking amount"), "abc");

    expect(screen.getByLabelText("Booking amount")).toHaveValue("");
  });

  // Spec 0002 form kit rules: the maximum is ₹99,99,99,999.99, under ₹100 crore.
  it("refuses a keystroke that would reach ₹100 crore", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<AmountField onValueChange={onValueChange} />);

    await user.type(screen.getByLabelText("Booking amount"), "1000000000");

    expect(screen.getByLabelText("Booking amount")).toHaveValue("10,00,00,000");
    expect(onValueChange).toHaveBeenLastCalledWith(10_00_00_000_00n);
  });

  it("shows a prefilled amount and follows a reset from outside", async () => {
    const user = userEvent.setup();
    render(<AmountField initial={12500050n} />);
    expect(screen.getByLabelText("Booking amount")).toHaveValue("1,25,000.5");

    await user.click(screen.getByRole("button", { name: "Reset" }));

    expect(screen.getByLabelText("Booking amount")).toHaveValue("");
  });
});
