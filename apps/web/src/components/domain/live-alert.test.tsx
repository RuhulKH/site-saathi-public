import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { LiveAlert } from "./live-alert";

describe("LiveAlert", () => {
  it("names who took the plot when known", () => {
    renderWithIntl(<LiveAlert plotNumber="57" takenBy="Suresh P." />);

    expect(screen.getByText("Plot 57 was just taken by Suresh P.")).toBeInTheDocument();
  });

  it("says the plot was taken when the taker is unknown", () => {
    renderWithIntl(<LiveAlert plotNumber="104" />);

    expect(screen.getByText("Plot 104 was just taken")).toBeInTheDocument();
    expect(screen.getByText("Choose another plot. The board now shows its new status.")).toBeInTheDocument();
  });

  // Spec 0005, AC-3.
  it("says a plot is not available, or which plot the buyer already holds", () => {
    const { unmount } = renderWithIntl(<LiveAlert plotNumber="12" reason="not_available" announce />);
    expect(screen.getByRole("alert")).toHaveTextContent("Plot 12 is not available");
    expect(screen.getByText("It is not open for booking. Choose another plot.")).toBeInTheDocument();
    unmount();

    renderWithIntl(<LiveAlert plotNumber="45" reason="hold_limit" announce />);
    expect(screen.getByRole("alert")).toHaveTextContent("You already hold plot 45");
  });

  it("is a quiet note by default, so stream updates are not announced one by one", () => {
    renderWithIntl(<LiveAlert plotNumber="104" />);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("Plot 104 was just taken");
  });

  it("becomes an alert only for the user's own failed claim", () => {
    renderWithIntl(<LiveAlert plotNumber="104" announce />);

    expect(screen.getByRole("alert")).toHaveTextContent("Plot 104 was just taken");
  });

  it("offers a labelled dismiss button that calls onDismiss", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    renderWithIntl(<LiveAlert plotNumber="104" onDismiss={onDismiss} />);

    await user.click(screen.getByRole("button", { name: "Dismiss alert" }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("has no dismiss button without onDismiss", () => {
    renderWithIntl(<LiveAlert plotNumber="104" />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
