import { describe, expect, it } from "vitest";

import {
  caretAfter,
  groupPhone,
  groupRupees,
  isoDateToLocal,
  isValidMobile,
  localToIsoDate,
  normalizePhone,
  paiseToRupees,
  rupeesToPaise,
  sanitizeRupees,
} from "./form-values";

describe("normalizePhone", () => {
  // covers: AC-8
  it("keeps the 10 digit number from a pasted +91 number with spaces and dashes", () => {
    expect(normalizePhone("+91 98765-43210")).toBe("9876543210");
  });

  it("strips a leading 91 only when 12 digits remain", () => {
    expect(normalizePhone("919876543210")).toBe("9876543210");
    expect(normalizePhone("9198765432")).toBe("9198765432");
  });

  it("strips a leading trunk 0", () => {
    expect(normalizePhone("09876543210")).toBe("9876543210");
  });

  it("drops brackets, dots, and letters", () => {
    expect(normalizePhone("(98765) 432.10")).toBe("9876543210");
    expect(normalizePhone("abc")).toBe("");
  });

  it("leaves a partly typed number as is", () => {
    expect(normalizePhone("98765")).toBe("98765");
    expect(normalizePhone("")).toBe("");
  });
});

describe("isValidMobile", () => {
  it("accepts 10 digits starting 6 to 9", () => {
    expect(isValidMobile("9876543210")).toBe(true);
    expect(isValidMobile("6000000000")).toBe(true);
  });

  // covers: AC-8
  it("rejects a number starting 5 or lower", () => {
    expect(isValidMobile("5876543210")).toBe(false);
    expect(isValidMobile("0876543210")).toBe(false);
  });

  it("rejects the wrong length or non digits", () => {
    expect(isValidMobile("987654321")).toBe(false);
    expect(isValidMobile("98765432101")).toBe(false);
    expect(isValidMobile("98765 43210")).toBe(false);
    expect(isValidMobile("")).toBe(false);
  });
});

describe("groupPhone", () => {
  it("splits after five digits as you type", () => {
    expect(groupPhone("9876543210")).toBe("98765 43210");
    expect(groupPhone("987654")).toBe("98765 4");
  });

  it("does not add a space for five digits or fewer", () => {
    expect(groupPhone("98765")).toBe("98765");
    expect(groupPhone("")).toBe("");
  });
});

describe("sanitizeRupees", () => {
  // covers: AC-8
  it("keeps the digits and the decimal point from a pasted amount", () => {
    expect(sanitizeRupees("₹1,25,000.5")).toBe("125000.5");
  });

  it("keeps only the first decimal point and at most two decimals", () => {
    expect(sanitizeRupees("1.2.3")).toBe("1.23");
    expect(sanitizeRupees("1.234")).toBe("1.23");
  });

  it("drops leading zeros but keeps a single zero", () => {
    expect(sanitizeRupees("007")).toBe("7");
    expect(sanitizeRupees("0")).toBe("0");
    expect(sanitizeRupees("0000.5")).toBe("0.5");
  });

  it("adds a zero before a bare decimal point", () => {
    expect(sanitizeRupees(".5")).toBe("0.5");
    expect(sanitizeRupees(".")).toBe("0.");
  });

  it("returns an empty string for text with no digits", () => {
    expect(sanitizeRupees("")).toBe("");
    expect(sanitizeRupees("abc")).toBe("");
  });

  it("accepts the maximum of ₹99,99,99,999.99", () => {
    expect(sanitizeRupees("999999999.99")).toBe("999999999.99");
  });

  // Spec 0002 form kit rules: the maximum is ₹99,99,99,999.99, under ₹100 crore (10^9 rupees).
  it("returns null for an amount of ₹100 crore or more", () => {
    expect(sanitizeRupees("1000000000")).toBeNull();
    expect(sanitizeRupees("9999999999.99")).toBeNull();
  });
});

describe("groupRupees", () => {
  it("groups the whole rupees the Indian way and keeps the decimals as typed", () => {
    expect(groupRupees("125000.5")).toBe("1,25,000.5");
    expect(groupRupees("999999999.99")).toBe("99,99,99,999.99");
    expect(groupRupees("1000")).toBe("1,000");
  });

  it("keeps a trailing decimal point while typing", () => {
    expect(groupRupees("1200.")).toBe("1,200.");
  });

  it("leaves short amounts alone", () => {
    expect(groupRupees("100")).toBe("100");
    expect(groupRupees("")).toBe("");
  });
});

describe("rupeesToPaise and paiseToRupees", () => {
  // covers: AC-8
  it("turns rupee text into whole paise", () => {
    expect(rupeesToPaise("125000.5")).toBe(12500050n);
    expect(rupeesToPaise("0.05")).toBe(5n);
    expect(rupeesToPaise("1.")).toBe(100n);
    expect(rupeesToPaise("999999999.99")).toBe(99999999999n);
  });

  it("treats an empty field as null", () => {
    expect(rupeesToPaise("")).toBeNull();
    expect(paiseToRupees(null)).toBe("");
  });

  it("turns whole paise back into rupee text without trailing zeros", () => {
    expect(paiseToRupees(12500050n)).toBe("125000.5");
    expect(paiseToRupees(100n)).toBe("1");
    expect(paiseToRupees(5n)).toBe("0.05");
    expect(paiseToRupees(0n)).toBe("0");
  });

  it("round trips every sanitized amount", () => {
    for (const text of ["0", "1", "0.5", "0.05", "125000.5", "999999999.99"]) {
      expect(paiseToRupees(rupeesToPaise(text))).toBe(text);
    }
  });
});

describe("isoDateToLocal and localToIsoDate", () => {
  it("reads YYYY-MM-DD as that local calendar day", () => {
    const date = isoDateToLocal("2026-10-24");
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 9, 24]);
  });

  it("writes a local date as zero padded YYYY-MM-DD", () => {
    expect(localToIsoDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("round trips without a time zone shift", () => {
    for (const iso of ["2026-01-01", "2026-03-31", "2026-12-31", "2028-02-29"]) {
      expect(localToIsoDate(isoDateToLocal(iso))).toBe(iso);
    }
  });
});

describe("caretAfter", () => {
  const isDigit = (char: string) => char >= "0" && char <= "9";

  it("places the caret after the nth significant character, skipping separators", () => {
    expect(caretAfter("1,25,000", 3, isDigit)).toBe(4);
    expect(caretAfter("98765 43210", 6, isDigit)).toBe(7);
  });

  it("puts the caret at the start for a count of zero or less", () => {
    expect(caretAfter("1,25,000", 0, isDigit)).toBe(0);
    expect(caretAfter("1,25,000", -2, isDigit)).toBe(0);
  });

  it("puts the caret at the end when the count runs past the text", () => {
    expect(caretAfter("1,25,000", 99, isDigit)).toBe(8);
  });
});
