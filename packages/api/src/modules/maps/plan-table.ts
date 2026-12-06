// No server dependencies: the editor's Table tab reads typed and pasted plan table rows this way (spec 0008, AC-16).

import { MAX_AREA_SQFT, PLOT_NUMBER_PATTERN } from "./doc";
import { MAX_PLAN_ROWS } from "./rules";

/** A row as typed or pasted, before it gets an id. Typed and pasted rows have no box on the plan picture. */
export type RowInput = { number: string; areaSqft: number | null };

/** A table row number as typed: trimmed, and passing the stored number rule; null when it does not. */
export function readRowNumber(text: string): string | null {
  const trimmed = text.trim();
  return PLOT_NUMBER_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * An area as typed, in square feet: `504`, `504.00`, `1,250.5`. Empty reads as no area (null). Anything that is
 * not a positive number of at most MAX_AREA_SQFT is `invalid`.
 */
export function readRowArea(text: string): number | null | "invalid" {
  const cleaned = text.trim().replaceAll(",", "");
  if (cleaned === "") return null;
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(cleaned)) return "invalid";
  const value = Number(cleaned);
  return value > 0 && value <= MAX_AREA_SQFT ? value : "invalid";
}

export type PasteResult =
  | { ok: true; rows: RowInput[] }
  | { ok: false; problem: "empty" }
  | { ok: false; problem: "lines"; lines: number[] }
  | { ok: false; problem: "too_many"; room: number };

/** A number and an area read from two pieces of a line, or null when either does not read. */
function readPair(numberText: string, areaText: string): RowInput | null {
  const number = readRowNumber(numberText);
  const areaSqft = readRowArea(areaText);
  return number === null || areaSqft === "invalid" ? null : { number, areaSqft };
}

/**
 * One pasted line as a number and an area: split at a tab; else at the last space (`12 B 1,250.5`), or failing
 * that at the first comma (`45,1,250`); a line with neither is a number alone.
 */
function readLine(line: string): RowInput | null {
  const trimmed = line.trim();
  if (trimmed.includes("\t")) {
    const [numberText = "", areaText = ""] = trimmed.split(/\t+/);
    return readPair(numberText, areaText);
  }
  const space = trimmed.search(/\s+\S+$/);
  const bySpace = space > 0 ? readPair(trimmed.slice(0, space), trimmed.slice(space)) : null;
  if (bySpace) return bySpace;
  const comma = trimmed.indexOf(",");
  if (comma > 0) return readPair(trimmed.slice(0, comma), trimmed.slice(comma + 1));
  return space > 0 ? null : readPair(trimmed, "");
}

/**
 * Pasted rows (AC-16): one per line, the number then the area, separated by a tab, a comma, or spaces; blank lines
 * are skipped and a line with only a number has no area. Any line that does not read refuses the whole paste,
 * naming its line numbers (1 based), and so does a paste that would take the table past MAX_PLAN_ROWS.
 */
export function parsePastedRows(text: string, existingRows: number): PasteResult {
  const rows: RowInput[] = [];
  const bad: number[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === "") return;
    const row = readLine(line);
    if (row) rows.push(row);
    else bad.push(index + 1);
  });
  if (bad.length > 0) return { ok: false, problem: "lines", lines: bad };
  if (rows.length === 0) return { ok: false, problem: "empty" };
  if (existingRows + rows.length > MAX_PLAN_ROWS)
    return { ok: false, problem: "too_many", room: Math.max(0, MAX_PLAN_ROWS - existingRows) };
  return { ok: true, rows };
}
