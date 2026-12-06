import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { PhoneInput } from "./phone-input";

function MobileField({
  onValueChange = () => {},
  onBlur,
}: {
  onValueChange?: (digits: string) => void;
  onBlur?: () => void;
}) {
  const [value, setValue] = React.useState("");
  return (
    <>
      <label htmlFor="mobile">Mobile number</label>
      <PhoneInput
        id="mobile"
        value={value}
        onBlur={onBlur}
        onValueChange={(digits) => {
          setValue(digits);
          onValueChange(digits);
        }}
      />
    </>
  );
}

describe("PhoneInput", () => {
  it("is a labelled phone field with the national number autofill hint", () => {
    render(<MobileField />);

    const input = screen.getByLabelText("Mobile number");
    expect(input).toHaveAttribute("type", "tel");
    expect(input).toHaveAttribute("inputmode", "tel");
    expect(input).toHaveAttribute("autocomplete", "tel-national");
  });

  // covers: AC-8 (value sourcing: the +91 prefix is fixed and not part of the stored value)
  it("shows a fixed +91 prefix outside the editable value", () => {
    render(<MobileField />);

    expect(screen.getByText("+91")).toBeInTheDocument();
    expect(screen.getByLabelText("Mobile number")).toHaveValue("");
  });

  // covers: AC-8
  it("keeps the 10 digit number from a pasted +91 number and shows it grouped", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<MobileField onValueChange={onValueChange} />);

    await user.click(screen.getByLabelText("Mobile number"));
    await user.paste("+91 98765-43210");

    expect(screen.getByLabelText("Mobile number")).toHaveValue("98765 43210");
    expect(onValueChange).toHaveBeenLastCalledWith("9876543210");
  });

  it("groups the number as five and five while typing", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<MobileField onValueChange={onValueChange} />);

    await user.type(screen.getByLabelText("Mobile number"), "9876543210");

    expect(screen.getByLabelText("Mobile number")).toHaveValue("98765 43210");
    expect(onValueChange).toHaveBeenLastCalledWith("9876543210");
  });

  it("drops a leading trunk 0", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<MobileField onValueChange={onValueChange} />);

    await user.click(screen.getByLabelText("Mobile number"));
    await user.paste("09876543210");

    expect(onValueChange).toHaveBeenLastCalledWith("9876543210");
  });

  it("passes blur through, so the form can validate on blur", async () => {
    const user = userEvent.setup();
    const onBlur = vi.fn();
    render(<MobileField onBlur={onBlur} />);

    await user.click(screen.getByLabelText("Mobile number"));
    await user.tab();

    expect(onBlur).toHaveBeenCalledTimes(1);
  });
});
