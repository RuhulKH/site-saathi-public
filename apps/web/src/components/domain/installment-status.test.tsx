import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { InstallmentStatus, shownStatusOf, type ShownStatus } from "./installment-status";

const row = (more: Partial<Parameters<typeof shownStatusOf>[0]>) =>
  shownStatusOf({ status: "due", overdue: false, dueDate: "2027-02-05", originalAmountPaise: null, ...more });

describe("shownStatusOf (spec 0011, AC-11, AC-15)", () => {
  it("shows replaced and closed rows first, then paid, then overdue, then awaiting, then the stored status", () => {
    expect(row({ status: "superseded", overdue: true })).toBe("superseded");
    expect(row({ status: "paid", originalAmountPaise: 3_125_000n, overdue: true })).toBe("closed");
    expect(row({ status: "paid", overdue: true })).toBe("paid");
    expect(row({ status: "partially_paid", overdue: true })).toBe("overdue");
    expect(row({ dueDate: null })).toBe("awaiting");
    expect(row({ status: "partially_paid" })).toBe("partially_paid");
    expect(row({})).toBe("due");
    expect(row({ status: "waived" })).toBe("waived");
  });
});

describe("InstallmentStatus (spec 0011, AC-19)", () => {
  it.each<[ShownStatus, string]>([
    ["due", "Due"],
    ["partially_paid", "Part paid"],
    ["paid", "Paid"],
    ["overdue", "Overdue"],
    ["awaiting", "Awaiting stage"],
    ["closed", "Closed at plan change"],
    ["superseded", "Replaced"],
    ["waived", "Waived"],
  ])("reads %s in words, with an icon screen readers skip", (status, words) => {
    renderWithIntl(<InstallmentStatus status={status} />);

    const badge = screen.getByText(words);
    expect(badge).toHaveTextContent(new RegExp(`^${words}$`));
    expect(badge.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
});
