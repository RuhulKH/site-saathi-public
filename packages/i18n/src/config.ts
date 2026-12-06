import type { Formats } from "use-intl";

/** v1 is English only; a second language adds a locale here plus its message folder (spec 0002). */
export const locales = ["en-IN"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "en-IN";

/** Every date and time renders in India time, never the device's zone. */
export const timeZone = "Asia/Kolkata";

/**
 * Shared ICU formats for numbers inside messages. Money, dates, times, and areas do not go
 * through ICU: callers format them with `format.ts` and pass the string, because `en-IN`
 * ICU data prints `Sept` and has no paise or lakh rules.
 */
export const formats = {
  number: {
    integer: { maximumFractionDigits: 0 },
  },
} satisfies Formats;
