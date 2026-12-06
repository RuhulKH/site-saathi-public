/**
 * Parsing rules for the form kit (spec 0002, form kit rules). Pure functions, so the app's zod
 * schemas validate with the same rules the inputs apply as you type.
 */

/* ---------------------------------------------------------------- phone */

/**
 * Normalizes typed or pasted text to the national number: strips spaces and dashes, a leading
 * `+91`, a leading `91` when 12 digits remain, and a leading `0`. Other characters are dropped.
 */
export function normalizePhone(raw: string) {
  let digits = raw.replace(/[\s-]/g, "");
  if (digits.startsWith("+91")) {
    digits = digits.slice(3);
  }
  digits = digits.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  }
  if (digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  return digits;
}

/** A valid Indian mobile number: 10 digits starting 6 to 9. */
export function isValidMobile(digits: string) {
  return /^[6-9]\d{9}$/.test(digits);
}

/** How a number reads while typing: `98765 43210`, `98765 4`, `9876`. */
export function groupPhone(digits: string) {
  return digits.length > 5 ? `${digits.slice(0, 5)} ${digits.slice(5)}` : digits;
}

/* ---------------------------------------------------------------- money */

/** ₹99,99,99,999.99 (under ₹100 crore) is the largest amount a money input takes. */
export const MAX_RUPEE_DIGITS = 9;

/**
 * Keeps digits and the first decimal point, at most two decimals, no leading zeros. Returns
 * `null` when the amount would exceed the maximum, so the input can refuse the keystroke.
 */
export function sanitizeRupees(raw: string): string | null {
  let whole = "";
  let fraction = "";
  let hasPoint = false;
  for (const char of raw) {
    if (char >= "0" && char <= "9") {
      if (!hasPoint) {
        whole += char;
      } else if (fraction.length < 2) {
        fraction += char;
      }
    } else if (char === "." && !hasPoint) {
      hasPoint = true;
    }
  }
  whole = whole.replace(/^0+(?=\d)/, "");
  if (whole.length > MAX_RUPEE_DIGITS) {
    return null;
  }
  if (hasPoint) {
    return `${whole || "0"}.${fraction}`;
  }
  return whole;
}

function groupIndian(digits: string) {
  if (digits.length <= 3) {
    return digits;
  }
  return `${digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${digits.slice(-3)}`;
}

/** Sanitized rupee text with Indian grouping: `125000.5` reads `1,25,000.5`. */
export function groupRupees(text: string) {
  const [whole = "", fraction] = text.split(".");
  return fraction === undefined ? groupIndian(whole) : `${groupIndian(whole)}.${fraction}`;
}

/** Sanitized rupee text to whole paise; an empty field is `null`. */
export function rupeesToPaise(text: string): bigint | null {
  if (text === "") {
    return null;
  }
  const [whole = "0", fraction = ""] = text.split(".");
  return BigInt(whole || "0") * 100n + BigInt(fraction.padEnd(2, "0"));
}

/** Whole paise to sanitized rupee text: `12500050n` is `125000.5`. */
export function paiseToRupees(paise: bigint | null) {
  if (paise === null) {
    return "";
  }
  const abs = paise < 0n ? -paise : paise;
  const fraction = (abs % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return fraction ? `${abs / 100n}.${fraction}` : `${abs / 100n}`;
}

/* ---------------------------------------------------------------- dates */

/** `YYYY-MM-DD` to a local calendar date (no time zone shift). */
export function isoDateToLocal(iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
}

/** A local calendar date to `YYYY-MM-DD`. */
export function localToIsoDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/* ---------------------------------------------------------------- caret */

/**
 * Where the caret belongs after reformatting: just after the `count`th character of `formatted`
 * that `isSignificant` accepts (digits, and the decimal point for money).
 */
export function caretAfter(formatted: string, count: number, isSignificant: (char: string) => boolean) {
  if (count <= 0) {
    return 0;
  }
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (isSignificant(formatted[i]!)) {
      seen++;
      if (seen === count) {
        return i + 1;
      }
    }
  }
  return formatted.length;
}
