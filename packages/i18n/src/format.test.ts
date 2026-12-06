import { describe, expect, it } from "vitest";

import {
  formatArea,
  formatDate,
  formatDateTime,
  formatMoney,
  formatPhone,
  formatTime,
  indiaDateKey,
  instantInIndia,
} from "./format";

describe("formatMoney, full mode (default)", () => {
  // covers: AC-6
  it("groups rupees the Indian way and shows paise only when not zero", () => {
    expect(formatMoney(125000050n)).toBe("₹12,50,000.50");
    expect(formatMoney(125000000n)).toBe("₹12,50,000");
    expect(formatMoney(10_00_00_000_00n)).toBe("₹10,00,00,000");
  });

  it("formats small amounts without grouping", () => {
    expect(formatMoney(0n)).toBe("₹0");
    expect(formatMoney(5n)).toBe("₹0.05");
    expect(formatMoney(99900n)).toBe("₹999");
  });

  it("accepts whole paise as a safe integer number", () => {
    expect(formatMoney(12500000)).toBe("₹1,25,000");
  });

  // covers: AC-6
  it("puts the minus before the rupee sign for a reversal", () => {
    expect(formatMoney(-12500000n)).toBe("-₹1,25,000");
    expect(formatMoney(-50n)).toBe("-₹0.50");
  });

  it("uses full mode when no mode is given", () => {
    expect(formatMoney(125000000n)).toBe(formatMoney(125000000n, { mode: "full" }));
  });
});

describe("formatMoney, receipt mode", () => {
  // covers: AC-6
  it("always shows exactly two decimals", () => {
    expect(formatMoney(120000n, { mode: "receipt" })).toBe("₹1,200.00");
    expect(formatMoney(12500050n, { mode: "receipt" })).toBe("₹1,25,000.50");
    expect(formatMoney(0n, { mode: "receipt" })).toBe("₹0.00");
  });

  it("keeps the sign before the rupee sign", () => {
    expect(formatMoney(-120000n, { mode: "receipt" })).toBe("-₹1,200.00");
  });
});

describe("formatMoney, short mode", () => {
  // covers: AC-6
  it("shows lakhs and crores with up to two decimals", () => {
    expect(formatMoney(125000000n, { mode: "short" })).toBe("₹12.5 L");
    expect(formatMoney(1250000000n, { mode: "short" })).toBe("₹1.25 Cr");
    expect(formatMoney(35_00_00_000_00n, { mode: "short" })).toBe("₹35 Cr");
  });

  it("shows exactly one lakh as 1 L", () => {
    expect(formatMoney(1_00_000_00n, { mode: "short" })).toBe("₹1 L");
  });

  // covers: AC-6
  it("shows an amount that rounds up to 100 lakh as 1 Cr, never 100 L", () => {
    expect(formatMoney(999999900n, { mode: "short" })).toBe("₹1 Cr");
    expect(formatMoney(99_99_500_00n, { mode: "short" })).toBe("₹1 Cr");
  });

  // covers: AC-6
  it("falls back to the full form under one lakh", () => {
    expect(formatMoney(9999999n, { mode: "short" })).toBe("₹99,999.99");
    expect(formatMoney(5000000n, { mode: "short" })).toBe("₹50,000");
  });

  it("rounds half up to hundredths of a lakh", () => {
    expect(formatMoney(12_34_500_00n, { mode: "short" })).toBe("₹12.35 L");
    expect(formatMoney(12_34_499_00n, { mode: "short" })).toBe("₹12.34 L");
  });

  it("keeps the sign for a negative short amount", () => {
    expect(formatMoney(-125000000n, { mode: "short" })).toBe("-₹12.5 L");
  });
});

describe("formatMoney input checks", () => {
  // covers: AC-6
  it("throws on fractional paise", () => {
    expect(() => formatMoney(1.5)).toThrow(TypeError);
  });

  it("throws on numbers that are not safe integers", () => {
    expect(() => formatMoney(Number.NaN)).toThrow(TypeError);
    expect(() => formatMoney(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => formatMoney(2 ** 53)).toThrow(TypeError);
  });

  it("never repeats the rejected value in the error message", () => {
    let message = "";
    try {
      formatMoney(123.45);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/whole paise/);
    expect(message).not.toContain("123.45");
  });
});

describe("date and time formatters", () => {
  // 15:45 IST on 24 Oct 2026 is 10:15 UTC.
  const quarterToFourIst = "2026-10-24T10:15:00Z";

  it("runs on a device set to New York, so India time is really being applied", () => {
    // EDT is UTC-4 in late October; this guards the test setup itself.
    expect(new Date(quarterToFourIst).getTimezoneOffset()).toBe(240);
  });

  // covers: AC-6
  it("formats the date, time, and both in India time", () => {
    expect(formatDate(quarterToFourIst)).toBe("24 Oct 2026");
    expect(formatTime(quarterToFourIst)).toBe("3:45 PM");
    expect(formatDateTime(quarterToFourIst)).toBe("24 Oct 2026, 3:45 PM");
  });

  // covers: AC-6
  it("shows midnight as 12:00 AM on the new India date", () => {
    const midnightIst = "2026-10-23T18:30:00Z";
    expect(formatTime(midnightIst)).toBe("12:00 AM");
    expect(formatDate(midnightIst)).toBe("24 Oct 2026");
  });

  it("shows noon as 12:00 PM", () => {
    expect(formatTime("2026-10-24T06:30:00Z")).toBe("12:00 PM");
  });

  // covers: AC-6
  it("rolls a 20:00 UTC timestamp over to the next India date", () => {
    expect(formatDateTime("2026-10-24T20:00:00Z")).toBe("25 Oct 2026, 1:30 AM");
  });

  // covers: AC-6
  it("uses pinned three letter month names, including Sep", () => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const shown = months.map((_, month) => formatDate(Date.UTC(2026, month, 15, 6, 30)));
    expect(shown).toEqual(months.map((name) => `15 ${name} 2026`));
  });

  it("does not pad single digit days and pads minutes", () => {
    // 09:05 IST on 5 Jan 2026 is 03:35 UTC.
    expect(formatDateTime("2026-01-05T03:35:00Z")).toBe("5 Jan 2026, 9:05 AM");
  });

  it("accepts a Date, an ISO string, and a timestamp alike", () => {
    const date = new Date(quarterToFourIst);
    expect(formatDateTime(date)).toBe("24 Oct 2026, 3:45 PM");
    expect(formatDateTime(date.getTime())).toBe("24 Oct 2026, 3:45 PM");
  });

  it("throws a RangeError for an invalid date", () => {
    expect(() => formatDate("not a date")).toThrow(RangeError);
    expect(() => formatTime(Number.NaN)).toThrow(RangeError);
    expect(() => formatDateTime(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe("India time inputs (spec 0010, AC-6)", () => {
  // The i18n project runs with TZ=America/New_York, so these prove the device zone never leaks in.
  it("reads a picked date and time as India time", () => {
    expect(instantInIndia("2026-11-24", "09:30")?.toISOString()).toBe("2026-11-24T04:00:00.000Z");
    expect(instantInIndia("2026-11-25", "00:15")?.toISOString()).toBe("2026-11-24T18:45:00.000Z");
  });

  it("refuses a malformed value or a day that does not exist", () => {
    expect(instantInIndia("2026-02-30", "10:00")).toBeNull();
    expect(instantInIndia("2026-11-24", "24:00")).toBeNull();
    expect(instantInIndia("24/11/2026", "10:00")).toBeNull();
    expect(instantInIndia("2026-11-24", "")).toBeNull();
  });

  it("gives an instant's India calendar date, across the date line from the device", () => {
    expect(indiaDateKey(new Date("2026-11-24T19:00:00.000Z"))).toBe("2026-11-25");
    expect(indiaDateKey(new Date("2026-11-24T18:29:00.000Z"))).toBe("2026-11-24");
  });
});

describe("formatArea", () => {
  // covers: AC-6
  it("groups square feet the Indian way and appends the unit label", () => {
    expect(formatArea(1200, "sq ft")).toBe("1,200 sq ft");
    expect(formatArea(1200.5, "sq ft")).toBe("1,200.5 sq ft");
    expect(formatArea(100000.5, "sq ft")).toBe("1,00,000.5 sq ft");
  });

  it("keeps at most two decimals and trims trailing zeros", () => {
    expect(formatArea(1200.25, "sq ft")).toBe("1,200.25 sq ft");
    expect(formatArea(1200.123, "sq ft")).toBe("1,200.12 sq ft");
    expect(formatArea(1200.1, "sq ft")).toBe("1,200.1 sq ft");
  });

  it("formats zero", () => {
    expect(formatArea(0, "sq ft")).toBe("0 sq ft");
  });

  it("uses whatever unit label the messages supply", () => {
    expect(formatArea(10, "वर्ग फुट")).toBe("10 वर्ग फुट");
  });

  it("throws a RangeError for negative or non finite areas", () => {
    expect(() => formatArea(-1, "sq ft")).toThrow(RangeError);
    expect(() => formatArea(Number.NaN, "sq ft")).toThrow(RangeError);
    expect(() => formatArea(Number.POSITIVE_INFINITY, "sq ft")).toThrow(RangeError);
  });
});

describe("formatPhone", () => {
  it("groups a 10 digit number as five and five", () => {
    expect(formatPhone("9876543210")).toBe("98765 43210");
  });

  it("drops a leading +91 before grouping", () => {
    expect(formatPhone("+919876543210")).toBe("98765 43210");
  });

  it("returns anything else unchanged", () => {
    expect(formatPhone("98765")).toBe("98765");
    expect(formatPhone("919876543210")).toBe("919876543210");
    expect(formatPhone("")).toBe("");
  });
});
