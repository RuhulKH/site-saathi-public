// Calendar dates for schedules (spec 0011): `YYYY-MM-DD` text, worked on as dates, never as instants, so a
// due date never moves with a server's or a browser's time zone. No server dependencies: the web app imports it.

import { PLAN_TIME_ZONE } from "./rules";

/** A calendar date, `2027-01-23`. */
export type CalendarDate = string;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const INDIA_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: PLAN_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function partsOf(date: CalendarDate): { year: number; month: number; day: number } {
  const match = DATE_PATTERN.exec(date);
  if (!match) throw new Error(`Not a calendar date: ${date}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function textOf(year: number, month: number, day: number): CalendarDate {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Whether a text is a real calendar date (`2027-02-30` is not). */
export function isCalendarDate(text: string): boolean {
  const match = DATE_PATTERN.exec(text);
  if (!match) return false;
  const { year, month, day } = partsOf(text);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** The number of days in a month (1 to 12) of a year. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A date plus a number of days. */
export function addDays(date: CalendarDate, days: number): CalendarDate {
  const { year, month, day } = partsOf(date);
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return textOf(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
}

/**
 * Day `dayOfMonth` of the month `months` after the date's month, clamped to that month's last day:
 * day 31 one month after January 2027 is 28 February 2027.
 */
export function addMonthsClamped(date: CalendarDate, months: number, dayOfMonth: number): CalendarDate {
  const { year, month } = partsOf(date);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  return textOf(targetYear, targetMonth, Math.min(dayOfMonth, daysInMonth(targetYear, targetMonth)));
}

/** The later of two dates. */
export function laterOf(a: CalendarDate, b: CalendarDate): CalendarDate {
  return a >= b ? a : b;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: CalendarDate, to: CalendarDate): number {
  const a = partsOf(from);
  const b = partsOf(to);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000);
}

/** The calendar date of an instant in Asia/Kolkata. Pass a Postgres clock reading, never the server's. */
export function indiaDateOf(at: Date): CalendarDate {
  return INDIA_DAY.format(at);
}

/** A `@db.Date` value as Prisma returns it (midnight UTC of that date) as a calendar date. */
export function calendarDateOf(value: Date): CalendarDate {
  return value.toISOString().slice(0, 10);
}

/** A calendar date as Prisma takes it for a `@db.Date` column (midnight UTC of that date). */
export function dateColumnOf(date: CalendarDate): Date {
  const { year, month, day } = partsOf(date);
  return new Date(Date.UTC(year, month - 1, day));
}
