import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { DateTimeText } from "./date-time-text";

// 15:45 IST on 24 Oct 2026; the test device is set to New York.
const ISSUED = "2026-10-24T10:15:00.000Z";

describe("DateTimeText", () => {
  // covers: AC-6
  it("shows the date and time in India time by default", () => {
    renderWithIntl(<DateTimeText value={ISSUED} />);

    expect(screen.getByText("24 Oct 2026, 3:45 PM")).toBeInTheDocument();
  });

  it("shows only the date or only the time when asked", () => {
    renderWithIntl(
      <>
        <DateTimeText value={ISSUED} variant="date" />
        <DateTimeText value={ISSUED} variant="time" />
      </>,
    );

    expect(screen.getByText("24 Oct 2026")).toBeInTheDocument();
    expect(screen.getByText("3:45 PM")).toBeInTheDocument();
  });

  it("puts the exact instant in a machine readable time element", () => {
    renderWithIntl(<DateTimeText value={new Date(ISSUED)} />);

    expect(screen.getByText("24 Oct 2026, 3:45 PM").tagName).toBe("TIME");
    expect(screen.getByText("24 Oct 2026, 3:45 PM")).toHaveAttribute("datetime", ISSUED);
  });
});
