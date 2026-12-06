import { describe, expect, it } from "vitest";

import { DISCOUNT_REASON_MAX_LENGTH } from "../prices/rules";
import { LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT, MAX_TOTAL_PAISE } from "./rules";
import { buyerInput, createBookingInput, listActiveHoldsInput, releaseInput } from "./schema";

const HOLD = "01a17293-46c8-7292-99f1-495712c09401";
const PLOT = "01a17293-46c8-7292-99f1-495712c09301";
const CLIENT_REF = "01a17293-46c8-7292-99f1-495712c09501";
const PLAN = "01a17293-46c8-7292-99f1-495712c09601";

const issuesOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) ?? [];

describe("buyerInput (spec 0005, AC-4)", () => {
  it("trims the name and leaves a blank address and email out", () => {
    const buyer = buyerInput.parse({ mobile: "9876543210", name: "  Asha Patel ", address: "   ", email: " " });

    expect(buyer).toEqual({ mobile: "9876543210", name: "Asha Patel", address: undefined, email: undefined });
  });

  it("keeps a typed address and email, trimmed", () => {
    const buyer = buyerInput.parse({
      mobile: "6000000001",
      name: "Ravi",
      address: " 12 MG Road ",
      email: " ravi@example.in ",
    });

    expect(buyer).toMatchObject({ address: "12 MG Road", email: "ravi@example.in" });
  });

  it.each([
    ["too short", "98765"],
    ["starting with 5", "5876543210"],
    ["with a space", "98765 43210"],
    ["with the country code", "+919876543210"],
  ])("refuses a mobile %s", (_, mobile) => {
    expect(buyerInput.safeParse({ mobile, name: "Asha" }).success).toBe(false);
  });

  it("refuses a blank name and an email that is not one", () => {
    expect(buyerInput.safeParse({ mobile: "9876543210", name: "   " }).success).toBe(false);
    expect(buyerInput.safeParse({ mobile: "9876543210", name: "Asha", email: "asha@" }).success).toBe(false);
  });
});

describe("releaseInput (spec 0005, AC-9)", () => {
  it("takes a customer's release with no reason or note", () => {
    expect(releaseInput.parse({ holdId: HOLD })).toEqual({ holdId: HOLD, reason: undefined, note: undefined });
  });

  it("takes a listed reason with no note", () => {
    expect(releaseInput.parse({ holdId: HOLD, reason: "no_cash" })).toEqual({ holdId: HOLD, reason: "no_cash" });
  });

  it("refuses Other with no note, or a note of only spaces, on the note", () => {
    for (const note of [undefined, "   "]) {
      const result = releaseInput.safeParse({ holdId: HOLD, reason: "other", note });

      expect(issuesOf(result)).toEqual([{ path: "note", message: "A note is required when the reason is other." }]);
    }
  });

  it("takes Other with a note, trimmed", () => {
    expect(releaseInput.parse({ holdId: HOLD, reason: "other", note: " Paid by cheque " })).toMatchObject({
      note: "Paid by cheque",
    });
  });

  it("refuses a reason that is not on the list", () => {
    expect(releaseInput.safeParse({ holdId: HOLD, reason: "released_by_customer" }).success).toBe(false);
  });
});

describe("createBookingInput (spec 0005, AC-5 to AC-7; spec 0010, AC-13, AC-14)", () => {
  const fromHold = {
    clientRef: CLIENT_REF,
    source: { kind: "hold", holdId: HOLD },
    expectedListPricePaise: 100n,
    plan: { planId: PLAN, expectedVersion: 1 },
  };

  it("needs the payment plan and the version the counter showed (spec 0011, AC-4)", () => {
    const { plan: _plan, ...noPlan } = fromHold;
    expect(createBookingInput.safeParse({ ...noPlan, amountPaise: 100n }).success).toBe(false);
    expect(
      createBookingInput.safeParse({ ...fromHold, plan: { planId: PLAN, expectedVersion: 0 }, amountPaise: 100n })
        .success,
    ).toBe(false);
  });

  it("takes the list price the counter showed and the booking amount; the server checks the amount against the total", () => {
    expect(
      createBookingInput.parse({ ...fromHold, expectedListPricePaise: 180_000_000n, amountPaise: 180_000_001n }),
    ).toEqual({
      ...fromHold,
      expectedListPricePaise: 180_000_000n,
      amountPaise: 180_000_001n,
      // Spec 0016, AC-10: no tokens shown means none expected.
      expectedTokenPaymentIds: [],
    });
  });

  it("refuses zero, a negative amount, and money sent as a number", () => {
    expect(createBookingInput.safeParse({ ...fromHold, amountPaise: 0n }).success).toBe(false);
    expect(createBookingInput.safeParse({ ...fromHold, amountPaise: -1n }).success).toBe(false);
    expect(createBookingInput.safeParse({ ...fromHold, expectedListPricePaise: 100, amountPaise: 100 }).success).toBe(
      false,
    );
  });

  it("takes an expected price of exactly ₹1,000 crore and refuses one paisa more", () => {
    const at = (expectedListPricePaise: bigint) =>
      createBookingInput.safeParse({ ...fromHold, expectedListPricePaise, amountPaise: 100n }).success;

    expect(at(MAX_TOTAL_PAISE)).toBe(true);
    expect(at(MAX_TOTAL_PAISE + 1n)).toBe(false);
  });

  it("takes a discount in whole rupees with its reason trimmed, and refuses paise or a missing or long reason", () => {
    const withDiscount = (amountPaise: bigint, reason: string) =>
      createBookingInput.safeParse({ ...fromHold, amountPaise: 100n, discount: { amountPaise, reason } });

    const taken = withDiscount(50_000_00n, "  Repeat buyer ");
    expect(taken.success && taken.data.discount).toEqual({ amountPaise: 50_000_00n, reason: "Repeat buyer" });
    expect(withDiscount(50_000_50n, "Repeat buyer").success).toBe(false);
    expect(withDiscount(0n, "Repeat buyer").success).toBe(false);
    expect(withDiscount(100n, "   ").success).toBe(false);
    expect(withDiscount(100n, "x".repeat(DISCOUNT_REASON_MAX_LENGTH + 1)).success).toBe(false);
  });

  it("needs the buyer for a direct booking, and a client reference that is a uuid", () => {
    const direct = {
      clientRef: CLIENT_REF,
      source: { kind: "direct", plotId: PLOT },
      expectedListPricePaise: 100n,
      plan: fromHold.plan,
      amountPaise: 100n,
    };

    expect(createBookingInput.safeParse(direct).success).toBe(false);
    expect(
      createBookingInput.safeParse({
        ...direct,
        source: { ...direct.source, buyer: { mobile: "9876543210", name: "Asha" } },
      }).success,
    ).toBe(true);
    expect(createBookingInput.safeParse({ ...fromHold, clientRef: "entry-1", amountPaise: 100n }).success).toBe(false);
  });
});

describe("listActiveHoldsInput", () => {
  it("pages 50 rows by default and refuses more than 100 or fewer than 1", () => {
    expect(listActiveHoldsInput.parse({}).limit).toBe(LIST_DEFAULT_LIMIT);
    expect(listActiveHoldsInput.safeParse({ limit: LIST_MAX_LIMIT }).success).toBe(true);
    expect(listActiveHoldsInput.safeParse({ limit: LIST_MAX_LIMIT + 1 }).success).toBe(false);
    expect(listActiveHoldsInput.safeParse({ limit: 0 }).success).toBe(false);
  });

  it("trims the search", () => {
    expect(listActiveHoldsInput.parse({ q: "  98765 " }).q).toBe("98765");
  });
});
