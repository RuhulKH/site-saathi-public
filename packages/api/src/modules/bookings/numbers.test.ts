import { describe, expect, it } from "vitest";

import {
  bookingScope,
  financialYear,
  formatBookingNumber,
  formatReceiptNumber,
  formatRefundNumber,
  receiptScope,
  refundScope,
} from "./numbers";

// Spec 0005, AC-8: receipts restart each 1 April, by the calendar date in Asia/Kolkata.
describe("financialYear", () => {
  it("turns at midnight on 1 April in India time, not UTC", () => {
    expect(financialYear(new Date("2026-03-31T23:59:00+05:30"))).toBe("2025-26");
    expect(financialYear(new Date("2026-04-01T00:01:00+05:30"))).toBe("2026-27");
    // 1 April 00:01 IST is still 31 March in UTC.
    expect(financialYear(new Date("2026-03-31T18:31:00Z"))).toBe("2026-27");
  });

  it("puts January to March in the year that started the April before, across a century", () => {
    expect(financialYear(new Date("2027-01-15T12:00:00+05:30"))).toBe("2026-27");
    expect(financialYear(new Date("2099-12-31T12:00:00+05:30"))).toBe("2099-00");
  });
});

describe("number formats", () => {
  it("pads booking numbers to four digits and receipts to five, growing past them", () => {
    expect(formatBookingNumber("AP", 12n)).toBe("AP-B-0012");
    expect(formatBookingNumber("AP", 12345n)).toBe("AP-B-12345");
    expect(formatReceiptNumber("AP", "2026-27", 45n)).toBe("AP/2026-27/00045");
    expect(formatReceiptNumber("AP", "2026-27", 123456n)).toBe("AP/2026-27/123456");
  });

  it("scopes booking numbers per site, and receipts per site and financial year", () => {
    expect(bookingScope("s1")).toBe("booking:s1");
    expect(receiptScope("s1", "2026-27")).toBe("receipt:s1:2026-27");
  });

  // Spec 0016, AC-9: refunds have their own series, apart from receipts.
  it("numbers refunds in their own series per site and financial year", () => {
    expect(formatRefundNumber("AP", "2026-27", 1n)).toBe("AP/RF/2026-27/00001");
    expect(formatRefundNumber("AP", "2026-27", 123456n)).toBe("AP/RF/2026-27/123456");
    expect(refundScope("s1", "2026-27")).toBe("refund:s1:2026-27");
  });
});
