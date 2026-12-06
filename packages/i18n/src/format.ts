import { timeZone } from "./config";

// Formatters (spec 0002, Key invariants and AC-6). They never log what they format; errors name
// the expected input, never the value.

/* ---------------------------------------------------------------- money */

export type MoneyMode = "full" | "short" | "receipt";

const PAISE_PER_RUPEE = 100n;
const PAISE_PER_LAKH = 1_00_000n * PAISE_PER_RUPEE;
const PAISE_PER_CRORE = 1_00_00_000n * PAISE_PER_RUPEE;

/** Money arrives as whole paise; turning API strings into `bigint` is the API layer's job. */
function toPaise(value: bigint | number): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  throw new TypeError("formatMoney expects whole paise as a bigint or a safe integer number");
}

/** Indian digit grouping for a non negative integer: 12,50,000 and 1,00,00,000. */
function groupIndian(digits: string) {
  if (digits.length <= 3) {
    return digits;
  }
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
}

/** Hundredths as `12.5`, `35`, `1.25`: two decimals at most, trailing zeros trimmed. */
function trimHundredths(hundredths: bigint) {
  const whole = groupIndian((hundredths / 100n).toString());
  const fraction = (hundredths % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/** Rounds `paise / unit` half up to hundredths, using whole number arithmetic only. */
function hundredthsOf(paise: bigint, unit: bigint) {
  const step = unit / 100n;
  return (paise + step / 2n) / step;
}

/**
 * Formats whole paise as rupees.
 * - `full` (default): Indian grouping, paise only when not zero: `₹12,50,000`, `₹1,25,000.50`.
 * - `receipt`: always two decimals: `₹1,200.00`. For receipts and ledgers.
 * - `short`: `₹12.5 L`, `₹1.25 Cr`; under ₹1 lakh it is the full form. Only for plot tiles,
 *   tooltips, and dashboard tiles; never on receipts, ledgers, exports, or inputs.
 * Negative amounts (reversals) put the minus before the rupee sign: `-₹1,25,000`.
 */
export function formatMoney(value: bigint | number, { mode = "full" }: { mode?: MoneyMode } = {}) {
  const paise = toPaise(value);
  const sign = paise < 0n ? "-" : "";
  const abs = paise < 0n ? -paise : paise;

  if (mode === "short" && abs >= PAISE_PER_LAKH) {
    const lakhs = hundredthsOf(abs, PAISE_PER_LAKH);
    // A lakh figure that rounds up to 100 L reads as 1 Cr, never `100 L`.
    if (abs < PAISE_PER_CRORE && lakhs < 100_00n) {
      return `${sign}₹${trimHundredths(lakhs)} L`;
    }
    return `${sign}₹${trimHundredths(hundredthsOf(abs, PAISE_PER_CRORE))} Cr`;
  }

  const rupees = groupIndian((abs / PAISE_PER_RUPEE).toString());
  const rest = (abs % PAISE_PER_RUPEE).toString().padStart(2, "0");
  if (mode === "receipt" || rest !== "00") {
    return `${sign}₹${rupees}.${rest}`;
  }
  return `${sign}₹${rupees}`;
}

/* ---------------------------------------------------------------- dates */

// Pinned, because `en-IN` gives `Sept` in current ICU data.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const partsFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
});

export type DateInput = Date | string | number;

/** Calendar parts of an instant in India time, whatever the device's zone. */
function istParts(input: DateInput) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Date formatters expect a valid Date, timestamp, or ISO string");
  }
  const parts: Record<string, number> = {};
  for (const part of partsFormat.formatToParts(date)) {
    if (part.type !== "literal") {
      parts[part.type] = Number(part.value);
    }
  }
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour! % 24,
    minute: parts.minute!,
  };
}

/** `24 Oct 2026`, in India time. */
export function formatDate(input: DateInput) {
  const { year, month, day } = istParts(input);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** `3:45 PM`, `12:00 AM` at midnight, in India time. */
export function formatTime(input: DateInput) {
  const { hour, minute } = istParts(input);
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** `24 Oct 2026, 3:45 PM`, in India time. */
export function formatDateTime(input: DateInput) {
  return `${formatDate(input)}, ${formatTime(input)}`;
}

const two = (value: number) => String(value).padStart(2, "0");

/** An instant's calendar date in India time as `YYYY-MM-DD`, the form a date input holds. */
export function indiaDateKey(input: DateInput) {
  const { year, month, day } = istParts(input);
  return `${year}-${two(month)}-${two(day)}`;
}

/** An instant's time of day in India time as `HH:MM` (24 hour), the form a time input holds. */
export function indiaTimeKey(input: DateInput) {
  const { hour, minute } = istParts(input);
  return `${two(hour)}:${two(minute)}`;
}

/**
 * The instant a date (`YYYY-MM-DD`) and a time (`HH:MM`) name in India time, whatever the device's zone:
 * what a picked schedule means (spec 0010, AC-6). Null when either is malformed or names no real day.
 */
export function instantInIndia(date: string, time: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!day || !clock) return null;
  const wall = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]), Number(clock[1]), Number(clock[2]));
  // Read that wall time back in India time; the difference is the zone's offset there.
  const seen = istParts(wall);
  const instant = new Date(wall - (Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) - wall));
  const back = istParts(instant);
  const same =
    `${back.year}-${two(back.month)}-${two(back.day)}` === date && `${two(back.hour)}:${two(back.minute)}` === time;
  return same ? instant : null;
}

/* ---------------------------------------------------------------- area and phone */

/**
 * Square feet with up to two decimals (trailing zeros trimmed) and Indian grouping:
 * `1,200 sq ft`, `1,00,000.5 sq ft`. The unit label comes from messages (`common.units.sqFt`).
 */
export function formatArea(sqFt: number, unitLabel: string) {
  if (!Number.isFinite(sqFt) || sqFt < 0) {
    throw new RangeError("formatArea expects a finite, non negative number of square feet");
  }
  const hundredths = BigInt(Math.round((sqFt + Number.EPSILON) * 100));
  return `${trimHundredths(hundredths)} ${unitLabel}`;
}

/** `98765 43210` from 10 digits or `+91` and 10 digits; anything else comes back unchanged. */
export function formatPhone(phone: string) {
  const match = /^(?:\+91)?(\d{5})(\d{5})$/.exec(phone);
  return match ? `${match[1]} ${match[2]}` : phone;
}
