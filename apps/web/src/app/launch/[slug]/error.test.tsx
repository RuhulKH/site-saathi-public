import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

import LaunchPageError from "./error";

// Spec 0018, AC-5: a first render of the public launch page that failed shows a calm message, never a raw error.

describe("the launch page's error screen (AC-5)", () => {
  it("says to try again shortly, without the error's own text", () => {
    const error = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:3000"), { digest: "1234567890" });
    renderWithIntl(<LaunchPageError error={error} reset={vi.fn()} />);

    expect(screen.getByRole("heading", { level: 1, name: "Please try again shortly" })).toBeTruthy();
    expect(screen.getByText("The launch page could not load just now.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ECONNREFUSED|10\.0\.0\.5|1234567890/);
  });

  it("renders the page again when Try again is pressed", async () => {
    const reset = vi.fn();
    renderWithIntl(<LaunchPageError error={new Error("down")} reset={reset} />);

    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
