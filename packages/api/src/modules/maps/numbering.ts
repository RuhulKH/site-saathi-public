// No server dependencies: the web app, the checks Web Worker, and the server all import this (spec 0007,
// "Number rules"). Duplicates, linking, missing numbers, and sort_order all go through these.

import { PLOT_NUMBER_PATTERN, type Pt } from "./doc";
import { centroid, smallestRectangle } from "./geometry";
import { MAX_PLOTS } from "./rules";

export type SplitNumber = { prefix: string; digits: string | null };

/**
 * A number's prefix (everything before its trailing digits, separators included) and those digits:
 * `A-12` is `A-` and `12`, `45` is `` and `45`. A number with no trailing digits has none.
 */
export function splitNumber(number: string): SplitNumber {
  const trimmed = number.trim();
  const match = /^(.*?)(\d+)$/.exec(trimmed);
  return match ? { prefix: match[1]!, digits: match[2]! } : { prefix: trimmed, digits: null };
}

/**
 * The form duplicates and linking compare: trimmed, inner spaces removed, uppercased, and the leading
 * zeros of the numeric part dropped, so `A-12`, `a-12`, and `A -12` are one plot, and so are `001` and `1`.
 */
export function normalizeNumber(number: string): string {
  const { prefix, digits } = splitNumber(number.replace(/\s+/g, ""));
  const upper = prefix.toUpperCase();
  if (digits === null) return upper;
  return upper + digits.replace(/^0+(?=\d)/, "");
}

/** Runs of digits and runs of other characters: `A-10b` is `A-`, `10`, `b`. */
function runs(text: string): string[] {
  return text.match(/\d+|\D+/g) ?? [];
}

function compareDigits(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/, "");
  const y = b.replace(/^0+(?=\d)/, "");
  if (x.length !== y.length) return x.length - y.length;
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Natural order: digit runs compare as numbers, other runs ignoring case, and a digit run sorts before
 * any other run (so `45` comes before `A-1`); ties break on the stored text. 2 before 10, `A-2` before
 * `A-10` before `B-1`.
 */
export function naturalCompare(a: string, b: string): number {
  const left = runs(a.trim());
  const right = runs(b.trim());
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const x = left[index]!;
    const y = right[index]!;
    const xDigits = /^\d/.test(x);
    const yDigits = /^\d/.test(y);
    if (xDigits && yDigits) {
      const order = compareDigits(x, y);
      if (order !== 0) return order;
    } else if (xDigits !== yDigits) {
      return xDigits ? -1 : 1;
    } else {
      const order = x.toUpperCase() < y.toUpperCase() ? -1 : x.toUpperCase() > y.toUpperCase() ? 1 : 0;
      if (order !== 0) return order;
    }
  }
  if (left.length !== right.length) return left.length - right.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Why a range does not read (AC-9, AC-10); the editor shows each in words. */
export type RangeProblem = "format" | "prefix" | "number" | "too_many";

/** Digits the range reads as a safe integer, at most this many. */
const RANGE_DIGITS_MAX = 9;

/**
 * A range as admins type it, `<prefix><start> to <prefix><end>` with one prefix at both ends, ascending
 * or descending: `95 to 110`, `110 to 95`, `A-1 to A-20`. The numbers keep the start's prefix as typed
 * and its zero padding (`001 to 010`).
 */
export function parseRange(text: string): { ok: true; numbers: string[] } | { ok: false; problem: RangeProblem } {
  const ends = text.trim().split(/\s+to\s+/i);
  if (ends.length !== 2) return { ok: false, problem: "format" };
  const start = splitNumber(ends[0]!);
  const end = splitNumber(ends[1]!);
  if (start.digits === null || end.digits === null) return { ok: false, problem: "format" };
  if (start.digits.length > RANGE_DIGITS_MAX || end.digits.length > RANGE_DIGITS_MAX)
    return { ok: false, problem: "number" };
  const samePrefix = (value: string) => value.replace(/\s+/g, "").toUpperCase();
  if (samePrefix(start.prefix) !== samePrefix(end.prefix)) return { ok: false, problem: "prefix" };

  const from = Number(start.digits);
  const to = Number(end.digits);
  const count = Math.abs(to - from) + 1;
  if (count > MAX_PLOTS) return { ok: false, problem: "too_many" };
  const pad = start.digits.length > 1 && start.digits.startsWith("0") ? start.digits.length : 0;
  const step = to >= from ? 1 : -1;
  const numbers = Array.from(
    { length: count },
    (_, index) => start.prefix + String(from + index * step).padStart(pad, "0"),
  );
  if (!numbers.every((number) => PLOT_NUMBER_PATTERN.test(number))) return { ok: false, problem: "number" };
  return { ok: true, numbers };
}

/** A prefix as numbers are grouped by it: spaces removed, uppercased. */
const prefixKey = (prefix: string) => prefix.replace(/\s+/g, "").toUpperCase();

/**
 * Expected ranges from a list of numbers (spec 0008, AC-8): runs of consecutive numbers per prefix, each written
 * as a range `parseRange` reads (`1 to 193`, `A-1 to A-20`, `7 to 7`), ordered by prefix, then by start. Numbers
 * without trailing digits and repeats are skipped.
 */
export function rangesOf(numbers: readonly string[]): string[] {
  const groups = new Map<string, Map<number, string>>();
  for (const number of numbers) {
    const { prefix, digits } = splitNumber(number);
    if (digits === null) continue;
    const group = groups.get(prefixKey(prefix)) ?? new Map<number, string>();
    if (!group.has(Number(digits))) group.set(Number(digits), number.trim());
    groups.set(prefixKey(prefix), group);
  }
  const runs: { prefix: string; start: number; range: string }[] = [];
  for (const group of groups.values()) {
    const values = [...group.keys()].toSorted((a, b) => a - b);
    let start = 0;
    for (let index = 1; index <= values.length; index += 1) {
      if (index < values.length && values[index]! === values[index - 1]! + 1) continue;
      const first = group.get(values[start]!)!;
      runs.push({
        prefix: splitNumber(first).prefix,
        start: values[start]!,
        range: `${first} to ${group.get(values[index - 1]!)!}`,
      });
      start = index;
    }
  }
  return runs
    .filter(({ range }) => parseRange(range).ok)
    .toSorted((a, b) => naturalCompare(a.prefix, b.prefix) || a.start - b.start)
    .map(({ range }) => range);
}

/** How many numbers a missing or outside list names before it says "and N more". */
export const NUMBER_LIST_MAX = 12;

/** The numbers a prefix lacks, or has outside every expected range (AC-12); only the first few are named. */
export type NumberGap = { prefix: string; kind: "missing" | "outside"; numbers: string[]; count: number };

/**
 * Missing numbers (AC-12): for each prefix an expected range covers, that range's numbers absent from the
 * map ("missing") and map numbers outside every range ("outside"); for any other prefix, the numeric gaps
 * between its lowest and highest number. Numbers without trailing digits, and ranges that do not read,
 * are skipped.
 */
export function numberGaps(numbers: readonly string[], ranges: readonly string[]): NumberGap[] {
  const present = new Map<string, Map<string, string>>();
  for (const number of numbers) {
    const { prefix, digits } = splitNumber(number);
    if (digits === null) continue;
    const key = prefixKey(prefix);
    const group = present.get(key) ?? new Map<string, string>();
    group.set(normalizeNumber(number), number.trim());
    present.set(key, group);
  }

  const expected = new Map<string, { prefix: string; numbers: Map<string, string> }>();
  for (const range of ranges) {
    const parsed = parseRange(range);
    if (!parsed.ok) continue;
    const prefix = splitNumber(parsed.numbers[0]!).prefix;
    const entry = expected.get(prefixKey(prefix)) ?? { prefix, numbers: new Map<string, string>() };
    for (const number of parsed.numbers) entry.numbers.set(normalizeNumber(number), number);
    expected.set(prefixKey(prefix), entry);
  }

  const gaps: NumberGap[] = [];
  const add = (prefix: string, kind: NumberGap["kind"], list: string[], count = list.length) => {
    if (count > 0) gaps.push({ prefix, kind, numbers: list.slice(0, NUMBER_LIST_MAX), count });
  };
  for (const [key, range] of expected) {
    const have = present.get(key) ?? new Map<string, string>();
    add(
      range.prefix,
      "missing",
      [...range.numbers].filter(([normal]) => !have.has(normal)).map(([, number]) => number),
    );
    add(
      range.prefix,
      "outside",
      [...have]
        .filter(([normal]) => !range.numbers.has(normal))
        .map(([, number]) => number)
        .toSorted(naturalCompare),
    );
  }
  for (const [key, have] of present) {
    if (expected.has(key)) continue;
    const typed = [...have.values()];
    const prefix = splitNumber(typed[0]!).prefix;
    const values = [...new Set(typed.map((number) => Number(splitNumber(number).digits)))].toSorted((a, b) => a - b);
    const named: string[] = [];
    let count = 0;
    for (let index = 1; index < values.length; index += 1) {
      for (let value = values[index - 1]! + 1; value < values[index]!; value += 1) {
        count += 1;
        if (named.length < NUMBER_LIST_MAX) named.push(`${prefix}${value}`);
        else {
          count += values[index]! - value - 1;
          break;
        }
      }
    }
    add(prefix, "missing", named, count);
  }
  return gaps.toSorted(
    (a, b) => naturalCompare(a.prefix, b.prefix) || (a.kind === b.kind ? 0 : a.kind === "missing" ? -1 : 1),
  );
}

/**
 * Auto number's row (AC-9): the plots whose centres lie in the strip between the first and last plots'
 * centres, no further from that line than half the shorter side of the first plot (pixels, so it works
 * before a scale is set), ordered along the line from the first plot.
 */
export function pickRow(
  plots: readonly { id: string; points: readonly Pt[] }[],
  firstId: string,
  lastId: string,
): string[] {
  const first = plots.find((plot) => plot.id === firstId);
  const last = plots.find((plot) => plot.id === lastId);
  if (!first || !last) return [];
  const a = centroid(first.points);
  const b = centroid(last.points);
  const along: Pt = [b[0] - a[0], b[1] - a[1]];
  const squared = along[0] ** 2 + along[1] ** 2;
  if (squared === 0) return [first.id];

  const length = Math.sqrt(squared);
  const halfWidth = smallestRectangle(first.points).width / 2;
  const slack = 1e-9;
  return plots
    .map((plot) => {
      const [x, y] = centroid(plot.points);
      const offset: Pt = [x - a[0], y - a[1]];
      return {
        id: plot.id,
        t: (offset[0] * along[0] + offset[1] * along[1]) / squared,
        off: Math.abs(offset[0] * along[1] - offset[1] * along[0]) / length,
      };
    })
    .filter(({ t, off }) => t >= -slack && t <= 1 + slack && off <= halfWidth + slack)
    .sort((left, right) => left.t - right.t)
    .map(({ id }) => id);
}
