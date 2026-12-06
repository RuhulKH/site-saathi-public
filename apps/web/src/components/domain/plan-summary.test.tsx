import { planSchedule } from "@site-saathi/api/modules/payments/schedule";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { PlanSummary } from "./plan-summary";

/** AC-3's rounding example: ₹9,99,999 on "25% down, 24 monthly", booked 23 Jan 2027. */
function rowsOf(totalPaise: bigint) {
  const result = planSchedule({
    plan: {
      type: "down_payment_emi",
      rules: { downPaymentBp: 2500, downPaymentDueDays: 7, count: 24, dayOfMonth: 5, startGapMonths: 1 },
    },
    startsOn: "2027-01-23",
    plotPricePaise: null,
    totalPaise,
  });
  if (!result.ok) throw new Error(result.reason);
  return result.rows;
}

describe("PlanSummary (spec 0011, AC-4)", () => {
  it("folds equal monthly installments into one line and keeps a last, larger one as its own row", async () => {
    const user = userEvent.setup();
    renderWithIntl(<PlanSummary rows={rowsOf(99_999_900n)} stageNames={new Map()} />);

    const list = screen.getByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Down payment30 Jan 2027₹2,50,000",
      "23 × ₹31,249 monthly from 5 Feb 2027",
      "Installment 24 of 245 Jan 2029₹31,272",
    ]);

    await user.click(screen.getByRole("button", { name: "Show all 25 rows" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(25);
    expect(screen.getByRole("button", { name: "Show fewer rows" })).toHaveAttribute("aria-expanded", "true");
  });

  it("says when there is nothing left to schedule", () => {
    renderWithIntl(<PlanSummary rows={[]} stageNames={new Map()} />);
    expect(screen.getByText("Nothing left to schedule.")).toBeInTheDocument();
  });
});
