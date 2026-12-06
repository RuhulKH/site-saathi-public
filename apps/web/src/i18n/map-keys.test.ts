import { CHECK_CODES } from "@site-saathi/api/modules/maps/checks";
import { DETECTION_REASONS } from "@site-saathi/api/modules/plans/detection";
import { getMessages } from "@site-saathi/i18n/messages";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import {
  CHECK_MESSAGE_KEYS,
  DETECTION_METHOD_MESSAGE_KEYS,
  DETECTION_REASON_MESSAGE_KEYS,
  REVIEW_REASON_MESSAGE_KEYS,
  ROW_STATUS_MESSAGE_KEYS,
} from "./map-keys";

// Spec 0008's words in the editor: the Plan tab's report, the Review tab's reasons, the Table tab's statuses, and the
// new checks. Each key must reach a real sentence in the en-IN messages, never the bare key.
const t = createTranslator({ locale: "en-IN", messages: getMessages("en-IN"), namespace: "mapEditor" });

describe("DETECTION_REASON_MESSAGE_KEYS (AC-9, AC-10)", () => {
  it("covers exactly the reasons detection can give", () => {
    expect(Object.keys(DETECTION_REASON_MESSAGE_KEYS).toSorted()).toEqual([...DETECTION_REASONS].toSorted());
  });

  it("says each reason in words", () => {
    const words = Object.fromEntries(
      DETECTION_REASONS.map((reason) => [reason, t(DETECTION_REASON_MESSAGE_KEYS[reason])]),
    );

    expect(words).toMatchObject({
      timeout: "It took longer than 3 minutes.",
      processor_unavailable: "The plan service did not respond.",
      no_numbers: "No plot numbers were found in the plan's text.",
    });
    expect(new Set(Object.values(words)).size).toBe(DETECTION_REASONS.length);
  });

  it("names how the plan was read", () => {
    expect([
      t(DETECTION_METHOD_MESSAGE_KEYS.vector),
      t(DETECTION_METHOD_MESSAGE_KEYS.raster),
      t(DETECTION_METHOD_MESSAGE_KEYS.none),
    ]).toEqual(["The PDF's lines and text", "The plan's picture", "Nothing readable"]);
  });
});

describe("REVIEW_REASON_MESSAGE_KEYS (AC-11, AC-13)", () => {
  it("gives every reason a plot needs a look its own words, with the numbers and the gap filled in", () => {
    expect({
      noNumber: t(REVIEW_REASON_MESSAGE_KEYS.no_number),
      severalNumbers: t(REVIEW_REASON_MESSAGE_KEYS.several_numbers, { numbers: "153, 6" }),
      noRow: t(REVIEW_REASON_MESSAGE_KEYS.no_row),
      severalRows: t(REVIEW_REASON_MESSAGE_KEYS.several_rows),
      rowNoArea: t(REVIEW_REASON_MESSAGE_KEYS.row_no_area),
      areaDiffers: t(REVIEW_REASON_MESSAGE_KEYS.area_differs, { percent: 6 }),
      noSize: t(REVIEW_REASON_MESSAGE_KEYS.no_size),
      noScale: t(REVIEW_REASON_MESSAGE_KEYS.no_scale),
      numberUsedTwice: t(REVIEW_REASON_MESSAGE_KEYS.number_used_twice),
    }).toEqual({
      noNumber: "No number",
      severalNumbers: "Several numbers: 153, 6",
      noRow: "No plan table row",
      severalRows: "Several plan table rows",
      rowNoArea: "Its table row has no area",
      areaDiffers: "Area differs by 6%",
      noSize: "No width and depth",
      noScale: "No scale yet",
      numberUsedTwice: "Number used twice",
    });
  });
});

describe("ROW_STATUS_MESSAGE_KEYS (AC-14)", () => {
  it("names each row status as the Table tab shows it, never by colour alone", () => {
    expect([
      t(ROW_STATUS_MESSAGE_KEYS.duplicate),
      t(ROW_STATUS_MESSAGE_KEYS.no_plot),
      t(ROW_STATUS_MESSAGE_KEYS.no_area),
      t(ROW_STATUS_MESSAGE_KEYS.area_differs, { percent: 6 }),
      t(ROW_STATUS_MESSAGE_KEYS.not_checked),
      t(ROW_STATUS_MESSAGE_KEYS.matched),
    ]).toEqual(["Duplicate row", "No plot", "No area", "Area differs by 6%", "Area not checked", "Matched"]);
  });
});

describe("CHECK_MESSAGE_KEYS (spec 0008, AC-5, AC-17)", () => {
  it("covers exactly the known checks", () => {
    expect(Object.keys(CHECK_MESSAGE_KEYS).toSorted()).toEqual([...CHECK_CODES].toSorted());
  });

  it("words the scale and plan table checks as the spec does", () => {
    expect(t(CHECK_MESSAGE_KEYS.scale_not_confirmed)).toMatch(/^Confirm the scale found on the plan\./);
    expect(t(CHECK_MESSAGE_KEYS.table_duplicate_row, { number: "45" })).toMatch(
      /^Plan table lists 45 more than once\./,
    );
    expect(t(CHECK_MESSAGE_KEYS.table_row_unmatched, { number: "45" })).toBe(
      "Plan table row 45 has no plot on the map.",
    );
    expect(t(CHECK_MESSAGE_KEYS.table_plot_unlisted, { number: "45" })).toBe("Plot 45 is not in the plan table.");
    expect(t(CHECK_MESSAGE_KEYS.table_area_mismatch, { number: "45", area: 700, inTable: 675 })).toBe(
      "Plot 45: 700 sq ft entered, 675 sq ft in the plan table.",
    );
  });
});
