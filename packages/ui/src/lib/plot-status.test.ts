import { describe, expect, it } from "vitest";

import { PATTERN_SHAPES, PLOT_STATUS_META, PLOT_STATUSES, patternDataUri, statusTokens } from "./plot-status";

describe("PLOT_STATUSES and PLOT_STATUS_META", () => {
  // covers: AC-2
  it("lists the seven PRD statuses in board order", () => {
    expect(PLOT_STATUSES).toEqual([
      "available",
      "held",
      "booked",
      "reserved",
      "owner_share",
      "not_for_sale",
      "blocked",
    ]);
  });

  // covers: AC-2
  it("gives each status the letter from the status table", () => {
    const letters = Object.fromEntries(PLOT_STATUSES.map((status) => [status, PLOT_STATUS_META[status].letter]));
    expect(letters).toEqual({
      available: "A",
      held: "H",
      booked: "B",
      reserved: "R",
      owner_share: "O",
      not_for_sale: "N",
      blocked: "X",
    });
  });

  // covers: AC-2
  it("gives every status a distinct letter, the cue left in forced colors mode", () => {
    const letters = PLOT_STATUSES.map((status) => PLOT_STATUS_META[status].letter);
    expect(new Set(letters).size).toBe(PLOT_STATUSES.length);
  });

  // covers: AC-2
  it("gives every status a distinct pattern, with only Available solid", () => {
    const patterns = PLOT_STATUSES.map((status) => PLOT_STATUS_META[status].pattern);
    expect(patterns.filter((pattern) => pattern === null)).toHaveLength(1);
    expect(PLOT_STATUS_META.available.pattern).toBeNull();
    expect(new Set(patterns).size).toBe(PLOT_STATUSES.length);
  });

  it("only refers to patterns that have a shape", () => {
    for (const status of PLOT_STATUSES) {
      const { pattern } = PLOT_STATUS_META[status];
      if (pattern) {
        expect(PATTERN_SHAPES).toHaveProperty(pattern);
      }
    }
  });
});

describe("statusTokens", () => {
  it("names the fill, pattern, and label custom properties", () => {
    expect(statusTokens("held")).toEqual({
      fill: "--status-held",
      pattern: "--status-held-pattern",
      label: "--status-held-label",
    });
  });

  it("turns underscores into dashes, as CSS token names use", () => {
    expect(statusTokens("not_for_sale").fill).toBe("--status-not-for-sale");
    expect(statusTokens("owner_share").label).toBe("--status-owner-share-label");
  });
});

describe("patternDataUri", () => {
  it("strokes a line pattern in the given color at its stroke width", () => {
    const uri = patternDataUri("diagonal", "#FFD19D");
    expect(uri).toBe(
      `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'%3E%3Cpath d='M-2 2l4-4M0 8l8-8M6 10l4-4' fill='none' stroke='%23FFD19D' stroke-width='2'/%3E%3C/svg%3E")`,
    );
  });

  it("fills a shape pattern in the given color", () => {
    const uri = patternDataUri("dots", "#4A505D");
    expect(uri).toContain("fill='%234A505D'");
    expect(uri).not.toContain("stroke");
  });

  it("uses the pattern's own tile size", () => {
    expect(patternDataUri("wideHatch", "#FFFFFE")).toContain("width='14' height='14'");
  });

  it("escapes the characters a CSS url() cannot hold raw", () => {
    const uri = patternDataUri("horizontal", "#050D1D");
    const body = uri.slice('url("'.length, -'")'.length);
    expect(body).not.toMatch(/[#<>]/);
  });
});
