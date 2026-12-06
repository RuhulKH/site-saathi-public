import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { DateInput } from "./date-input";

function BookingDateField({
  initial = null,
  onValueChange = () => {},
  ...props
}: {
  initial?: string | null;
  onValueChange?: (value: string | null) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
}) {
  const [value, setValue] = React.useState<string | null>(initial);
  return (
    <>
      <label id="booking-date-label" htmlFor="booking-date">
        Booking date
      </label>
      <DateInput
        id="booking-date"
        labelId="booking-date-label"
        value={value}
        placeholder="Pick a date"
        formatValue={(iso) => `formatted ${iso}`}
        onValueChange={(next) => {
          setValue(next);
          onValueChange(next);
        }}
        {...props}
      />
    </>
  );
}

const nativeInput = () => screen.getByLabelText("Booking date", { selector: "input" });

describe("DateInput, native picker (touch devices)", () => {
  it("is labelled and holds the date as YYYY-MM-DD", () => {
    render(<BookingDateField initial="2026-10-24" min="2026-10-01" max="2026-12-31" />);

    expect(nativeInput()).toHaveAttribute("type", "date");
    expect(nativeInput()).toHaveValue("2026-10-24");
    expect(nativeInput()).toHaveAttribute("min", "2026-10-01");
    expect(nativeInput()).toHaveAttribute("max", "2026-12-31");
  });

  it("emits the picked date, and null when cleared", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<BookingDateField onValueChange={onValueChange} />);

    await user.type(nativeInput(), "2026-10-24");
    expect(onValueChange).toHaveBeenLastCalledWith("2026-10-24");

    await user.clear(nativeInput());
    expect(onValueChange).toHaveBeenLastCalledWith(null);
  });
});

describe("DateInput, calendar popover (mouse and trackpad)", () => {
  it("names the trigger by the field label and the placeholder when empty", () => {
    render(<BookingDateField />);

    expect(screen.getByRole("button", { name: "Booking date Pick a date" })).toBeInTheDocument();
  });

  it("shows the chosen date through formatValue", () => {
    render(<BookingDateField initial="2026-10-24" />);

    expect(screen.getByRole("button", { name: "Booking date formatted 2026-10-24" })).toBeInTheDocument();
  });

  it("emits the day picked in the calendar and closes it", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<BookingDateField min="2026-10-01" onValueChange={onValueChange} />);

    await user.click(screen.getByRole("button", { name: "Booking date Pick a date" }));
    await user.click(await screen.findByRole("button", { name: /October 24(th)?, 2026/ }));

    expect(onValueChange).toHaveBeenLastCalledWith("2026-10-24");
    expect(screen.getByRole("button", { name: "Booking date formatted 2026-10-24" })).toBeInTheDocument();
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  it("disables days outside min and max", async () => {
    const user = userEvent.setup();
    render(<BookingDateField min="2026-10-10" max="2026-10-20" />);

    await user.click(screen.getByRole("button", { name: "Booking date Pick a date" }));

    expect(await screen.findByRole("button", { name: /October 9(th)?, 2026/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /October 15(th)?, 2026/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /October 21(st)?, 2026/ })).toBeDisabled();
  });

  it("disables both the native input and the calendar trigger", () => {
    render(<BookingDateField disabled />);

    expect(nativeInput()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Booking date Pick a date" })).toBeDisabled();
  });
});
