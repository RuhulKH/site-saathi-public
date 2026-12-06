import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button, buttonVariants } from "./button";

describe("buttonVariants", () => {
  it("keeps the outline border on a link styled as a button, as Button does", () => {
    const classes = buttonVariants({ variant: "outline" }).split(" ");

    expect(classes).toContain("border-border");
    expect(classes).not.toContain("border-transparent");
  });
});

describe("Button", () => {
  it("runs its action on click", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Confirm booking</Button>);

    await user.click(screen.getByRole("button", { name: "Confirm booking" }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not submit a form unless asked to", () => {
    render(<Button>Confirm booking</Button>);

    expect(screen.getByRole("button", { name: "Confirm booking" })).toHaveAttribute("type", "button");
  });

  it("blocks presses while loading and tells assistive tech it is busy", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Saving
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Saving" });
    await user.click(button);

    expect(onClick).not.toHaveBeenCalled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
  });

  it("stays focusable while loading, so focus is not lost mid submit", async () => {
    const user = userEvent.setup();
    render(<Button loading>Saving</Button>);

    await user.tab();

    expect(screen.getByRole("button", { name: "Saving" })).toHaveFocus();
  });

  it("leaves the tab order when disabled", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Button disabled>Confirm booking</Button>
        <Button>Cancel</Button>
      </>,
    );

    await user.tab();

    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Confirm booking" })).toBeDisabled();
  });
});
