import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MAX_AREA_SQFT } from "./doc";
import * as rules from "./rules";

// The plan processor keeps its own copy of these rules in Python (apps/plan-processor/app/rules.py, spec 0008).
// If the two drift, detection breaks quietly: an outline over the worker's MAX_POINTS fails the answer's schema,
// and every upload opens empty with reason `error`. This reads the Python source and compares the values.

const processorApp = new URL("../../../../../apps/plan-processor/app/", import.meta.url);
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, processorApp)), "utf8");

/** `NAME = value` lines of a Python module, values as JavaScript reads them (`180_000_000` is 180000000). */
function pythonConstants(source: string): Map<string, number | string> {
  const found = new Map<string, number | string>();
  for (const [, name, raw] of source.matchAll(/^([A-Z][A-Z0-9_]*) = (.+)$/gm)) {
    const value = raw!.trim();
    const text = /^"(.*)"$/.exec(value);
    if (text) found.set(name!, text[1]!);
    else if (/^[\d_.]+$/.test(value)) found.set(name!, Number(value.replaceAll("_", "")));
  }
  return found;
}

const MIRRORED = [
  "BACKGROUND_MAX_EDGE",
  "MAX_DPI",
  "MAX_PIXELS",
  "PREVIEW_MAX_EDGE",
  "PREVIEW_MAX_BYTES",
  "MAX_POINTS",
  "LABEL_MAX",
  "DETECT_DEADLINE_MS",
  "DETECTOR_VERSION",
  "MAX_REPORT_NOTES",
  "MAX_SEGMENTS",
  "MIN_SEGMENT_PX",
  "SCALE_MIN_VOTES",
  "SCALE_AGREE_RATIO",
  "SCALE_MIN_SHARE",
  "PLOT_COLOUR_MIN_SHARE",
  "PLOT_BLOCK_FACTOR",
  "RASTER_MAX_EDGE",
  "DESKEW_MIN_DEG",
  "DESKEW_MAX_DEG",
  "CROP_PAD_RATIO",
] as const;

describe("the plan processor's copy of the rules (spec 0008)", () => {
  const python = pythonConstants(read("rules.py"));

  it.each(MIRRORED)("holds the same %s", (name) => {
    expect(python.get(name)).toBe(rules[name]);
  });

  // covers: AC-6 (the use words are the same patterns on both sides, in the same order)
  it("holds the same use words, in the same order", () => {
    const words = [...read("rules.py").matchAll(/\("(\w+)", re\.compile\(r"(.+?)"\)\)/g)].map(([, kind, pattern]) => ({
      kind,
      pattern,
    }));
    expect(words).toEqual(rules.USE_WORDS.map(({ kind, pattern }) => ({ kind, pattern: pattern.source })));
  });

  // covers: AC-7 (a table area past the stored bound is read as no area on both sides)
  it("reads table areas up to the same largest area the draft stores", () => {
    expect(pythonConstants(read("detect/table.py")).get("MAX_AREA_SQFT")).toBe(MAX_AREA_SQFT);
  });
});

describe("detection timing (spec 0008, AC-9)", () => {
  it("lets the processor's own deadline answer before the worker stops waiting", () => {
    expect(rules.DETECT_DEADLINE_MS).toBeLessThan(rules.DETECT_TIMEOUT_MS);
  });
});
