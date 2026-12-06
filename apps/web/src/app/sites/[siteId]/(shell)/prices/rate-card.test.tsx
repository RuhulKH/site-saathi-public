import type { DraftCharge, Premium } from "@site-saathi/api/modules/prices/schema";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { RateCard } from "./rate-card";

const id = (n: number) => `01a17293-46c8-7292-99f1-4957${String(n).padStart(8, "0")}`;

/** Aladdin Park's version 7 (spec 0010, verify.md), plus a tag rebate and a custom charge. */
const PREMIUMS: Premium[] = [
  { id: id(1), when: "corner", ratePaisePerSqft: 100_00n },
  { id: id(2), when: "facing", facings: ["e", "ne"], ratePaisePerSqft: 50_00n },
  { id: id(3), when: "tag", tag: "Transformer side", ratePaisePerSqft: -50_00n },
];
const CHARGES: DraftCharge[] = [
  { id: id(11), code: "development", basis: "per_sqft", amountPaise: 150_00n },
  { id: id(12), code: "legal", basis: "flat", amountPaise: 15_000_00n },
  { id: id(13), code: "custom", label: "Club membership", basis: "flat", amountPaise: 50_000_00n },
];

/** Each row of the card as "name value", in the order shown (the name and value sit side by side). */
const rows = () =>
  screen.getAllByRole("listitem").map((item) => Array.from(item.children, (part) => part.textContent).join(" "));

describe("RateCard (spec 0010, AC-1)", () => {
  it("states the base rate, each premium in words with adds or takes off, and each charge with its basis", () => {
    renderWithIntl(<RateCard baseRatePaisePerSqft={1_400_00n} premiums={PREMIUMS} charges={CHARGES} />);

    expect(screen.getByText("₹1,400 per sq.ft")).toBeInTheDocument();
    expect(rows()).toEqual([
      "Corner adds ₹100 per sq.ft",
      "Facing E, NE adds ₹50 per sq.ft",
      "Tag Transformer side takes off ₹50 per sq.ft",
      "Development ₹150 per sq.ft",
      "Legal ₹15,000 per plot",
      "Club membership ₹50,000 per plot",
    ]);
  });

  it("keeps paise in a per sq.ft rate", () => {
    renderWithIntl(
      <RateCard
        baseRatePaisePerSqft={1_234_50n}
        premiums={[{ id: id(1), when: "main_road", ratePaisePerSqft: 12_50n }]}
        charges={[]}
      />,
    );

    expect(screen.getByText("₹1,234.50 per sq.ft")).toBeInTheDocument();
    expect(rows()).toEqual(["Main road adds ₹12.50 per sq.ft"]);
  });

  it("says Not set for a draft's missing base rate and charge amounts", () => {
    renderWithIntl(
      <RateCard
        baseRatePaisePerSqft={null}
        premiums={[{ id: id(1), when: "garden_facing", ratePaisePerSqft: 75_00n }]}
        charges={[{ id: id(11), code: "registration", basis: "flat", amountPaise: null }]}
      />,
    );

    expect(screen.getAllByText("Not set")).toHaveLength(2);
    expect(rows()).toEqual(["Garden facing adds ₹75 per sq.ft", "Registration Not set"]);
  });

  it("says so when a version has no premiums and no charges", () => {
    renderWithIntl(<RateCard baseRatePaisePerSqft={1_000_00n} premiums={[]} charges={[]} />);

    expect(screen.getByText("No premiums.")).toBeInTheDocument();
    expect(screen.getByText("No charges.")).toBeInTheDocument();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("is read only: no field, button, or picker", () => {
    renderWithIntl(<RateCard baseRatePaisePerSqft={1_400_00n} premiums={PREMIUMS} charges={CHARGES} />);

    for (const role of ["textbox", "spinbutton", "combobox", "checkbox", "button"] as const) {
      expect(screen.queryAllByRole(role), role).toHaveLength(0);
    }
  });
});
