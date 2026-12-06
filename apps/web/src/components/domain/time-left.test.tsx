import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { deadlineText, timeLeftOf, TimeLeftText } from "./time-left";

// Spec 0016, AC-13: a hold's time left, on the server's clock.

const NOW = new Date("2026-11-29T06:30:00.000Z"); // 12:00 PM in India
const after = (ms: number) => new Date(NOW.getTime() + ms);
const MINUTE = 60_000;

describe("timeLeftOf", () => {
  it("is ending at the deadline and past it", () => {
    expect(timeLeftOf(NOW, NOW)).toEqual({ kind: "ending" });
    expect(timeLeftOf(after(-5_000), NOW)).toEqual({ kind: "ending" });
  });

  it("rounds minutes up, so a live hold never reads 0 min left", () => {
    expect(timeLeftOf(after(30_000), NOW)).toEqual({ kind: "left", hours: 0, minutes: 1, soon: true });
    expect(timeLeftOf(after(59 * MINUTE + 30_000), NOW)).toEqual({ kind: "left", hours: 1, minutes: 0, soon: false });
    expect(timeLeftOf(after(130 * MINUTE), NOW)).toEqual({ kind: "left", hours: 2, minutes: 10, soon: false });
  });

  it("is soon under 15 minutes, and not at 15", () => {
    expect(timeLeftOf(after(15 * MINUTE - 1), NOW)).toMatchObject({ soon: true });
    expect(timeLeftOf(after(15 * MINUTE), NOW)).toMatchObject({ soon: false });
  });
});

describe("TimeLeftText", () => {
  it("says hours and minutes from an hour, with no Expiring soon", () => {
    renderWithIntl(<TimeLeftText expiresAt={after(110 * MINUTE)} now={NOW} />);

    expect(screen.getByText("1 h 50 min left")).toBeInTheDocument();
    expect(screen.queryByText("Expiring soon")).not.toBeInTheDocument();
  });

  it("adds Expiring soon in words under 15 minutes, and keeps the count itself out of live announcements", () => {
    renderWithIntl(<TimeLeftText expiresAt={after(12 * MINUTE)} now={NOW} />);

    expect(screen.getByText("12 min left")).toHaveAttribute("aria-live", "off");
    expect(screen.getByText("Expiring soon")).toBeInTheDocument();
  });

  it("says Ending… at zero until the live event arrives", () => {
    renderWithIntl(<TimeLeftText expiresAt={after(-1_000)} now={NOW} />);

    expect(screen.getByText("Ending…")).toBeInTheDocument();
    expect(screen.queryByText("Expiring soon")).not.toBeInTheDocument();
  });
});

describe("deadlineText", () => {
  it("gives only the India time on the same India day, else the date too", () => {
    expect(deadlineText(after(120 * MINUTE), NOW)).toBe("2:00 PM");
    expect(deadlineText(after(48 * 60 * MINUTE), NOW)).toBe("1 Dec 2026, 12:00 PM");
  });
});
