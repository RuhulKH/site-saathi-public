import type { Booked } from "@/app/sites/[siteId]/(shell)/counter/cash-entry";
import type { ReceiptData } from "@/components/domain/receipt-view";

/** Ids shared by the booking screen tests (uuid v7, as the database makes them). */
export const IDS = {
  site: "01a17293-46c8-7292-99f1-495712c09227",
  plot: "01a17293-46c8-7292-99f1-495712c09301",
  otherPlot: "01a17293-46c8-7292-99f1-495712c09302",
  hold: "01a17293-46c8-7292-99f1-495712c09401",
  otherHold: "01a17293-46c8-7292-99f1-495712c09402",
  booking: "01a17293-46c8-7292-99f1-495712c09601",
  payment: "01a17293-46c8-7292-99f1-495712c09701",
  installment: "01a17293-46c8-7292-99f1-495712c09801",
  plan: "01a17293-46c8-7292-99f1-495712c09901",
  otherPlan: "01a17293-46c8-7292-99f1-495712c09902",
} as const;

/**
 * Spec 0016: Postgres's clock in a `holds.listActive` answer, and a hold deadline 1 h 50 min after it (rounded up from
 * 1 h 49 min 30 s, so a screen's clock a moment behind still reads the same minute).
 */
export const HOLDS_NOW = new Date("2026-11-03T05:40:30.000Z");
export const HOLD_EXPIRES_AT = new Date("2026-11-03T07:30:00.000Z");

/** A site plan as `paymentPlans.forCounter` returns it (spec 0011): by default "Pay in full", the site default. */
export function counterPlan(overrides: Record<string, unknown> = {}) {
  return {
    id: IDS.plan,
    name: "Pay in full",
    version: 1,
    isDefault: true,
    type: "full_payment",
    rules: { discountBp: 0, dueDays: 15 },
    ...overrides,
  };
}

/** `paymentPlans.forCounter`: the plans, no stages, and today. */
export function counterPlans(plans: unknown[] = [counterPlan()], today = "2027-01-23") {
  return { plans, stages: [], today };
}

/**
 * Plot 12's receipt: ₹1,00,000 booking amount on a ₹18,00,000 total, taken by Meera at Aladdin Park, applied to
 * the ₹4,50,000 down payment of "25% down, 24 monthly" (spec 0011).
 */
export function receipt(copy: ReceiptData["copy"] = "duplicate"): ReceiptData {
  return {
    copy,
    receiptNumber: "AP/2026-27/00001",
    bookingNumber: "AP-B-0001",
    issuedAt: new Date("2026-11-03T05:30:00.000Z"),
    amountPaise: 10_000_000n,
    listPricePaise: 180_000_000n,
    discountPaise: 0n,
    totalPaise: 180_000_000n,
    buyer: { name: "Asha Patel", mobile: "9876543210" },
    plot: { number: "12", widthFt: 12, depthFt: 40, areaSqft: 480 },
    receivedBy: "Meera Staff",
    site: {
      name: "Aladdin Park",
      address: { line: null, locality: null, taluka: null, district: null, state: null, pin: null },
      rera: null,
    },
    purpose: "booking_amount",
    schedule: {
      v: 1,
      settled: [{ installmentId: IDS.installment, kind: "down_payment", appliedPaise: 10_000_000n, nowPaid: false }],
      paidToDatePaise: 10_000_000n,
      payablePaise: 180_000_000n,
      balancePaise: 170_000_000n,
      nextDue: { kind: "down_payment", dueDate: "2026-11-10", leftPaise: 35_000_000n },
    },
  };
}

/** `bookings.create`'s answer for a new booking of plot 12, or a resend of it (`replayed`). */
export function booked({ replayed = false } = {}): Booked {
  return {
    outcome: "booked",
    replayed,
    booking: { id: IDS.booking, number: "AP-B-0001" },
    payment: { id: IDS.payment, receiptNumber: "AP/2026-27/00001" },
    receipt: receipt(replayed ? "duplicate" : "original"),
    bookingStatus: "active",
  };
}

/** Spec 0016, AC-4: plot 12's ₹11,000 token receipt, holding the plot until 1 Dec 2026, 12:00 PM India time. */
export function tokenReceipt(copy: ReceiptData["copy"] = "original"): ReceiptData {
  return {
    ...receipt(copy),
    receiptNumber: "AP/2026-27/00012",
    bookingNumber: null,
    amountPaise: 11_000_00n,
    listPricePaise: null,
    discountPaise: null,
    totalPaise: null,
    purpose: "token",
    schedule: null,
    token: { holdUntil: new Date("2026-12-01T06:30:00.000Z") },
  };
}
