import { SiteApprovalKind, SiteStatus } from "@site-saathi/db";
import { describe, expect, it } from "vitest";

import {
  APPROVAL_KINDS,
  approvalRefusalOf,
  cardReadOf,
  expiryOf,
  fixedDecimal,
  hasRequiredReason,
  hundredthsOf,
  INDIAN_STATES,
  isSharePct,
  isSiteArea,
  launchWarningsOf,
  MOVE_FROM,
  moveTarget,
  movesFrom,
  ownersRefusalOf,
  parseCoordinates,
  sameCardRead,
  SITE_MOVES,
  SITE_SLUG_PATTERN,
  SITE_STATUSES,
  sharePctOf,
  sharesTotalOf,
  siteAddressParts,
  surveyRepeatAt,
  type ApprovalDraft,
  type LaunchFacts,
  type SiteAddress,
} from "./rules";

describe("the status path (spec 0012, AC-10)", () => {
  it("holds exactly the database's statuses and approval kinds", () => {
    expect([...SITE_STATUSES].toSorted()).toEqual(Object.values(SiteStatus).toSorted());
    expect([...APPROVAL_KINDS].toSorted()).toEqual(Object.values(SiteApprovalKind).toSorted());
  });

  it("offers only the allowed moves from each status", () => {
    expect(Object.fromEntries(SITE_STATUSES.map((status) => [status, movesFrom(status)]))).toEqual({
      draft: [],
      pre_launch: ["launch"],
      launched: ["undo_launch", "mark_sold_out"],
      sold_out: ["close"],
      closed: ["reopen"],
    });
  });

  it("lands each move on its status, and Reopen on Launched only while a plot is Available (AC-14)", () => {
    expect(SITE_MOVES.map((move) => [MOVE_FROM[move], moveTarget(move, 0)])).toEqual([
      ["pre_launch", "launched"],
      ["launched", "pre_launch"],
      ["launched", "sold_out"],
      ["sold_out", "closed"],
      ["closed", "sold_out"],
    ]);
    expect(moveTarget("reopen", 1)).toBe("launched");
  });

  it("asks a reason of 3 or more characters only for Undo launch and Reopen (AC-15)", () => {
    for (const move of ["undo_launch", "reopen"] as const) {
      expect(hasRequiredReason(move, undefined)).toBe(false);
      expect(hasRequiredReason(move, "  ok  ")).toBe(false);
      expect(hasRequiredReason(move, "Map fix")).toBe(true);
    }
    for (const move of ["launch", "mark_sold_out", "close"] as const)
      expect(hasRequiredReason(move, undefined)).toBe(true);
  });
});

describe("expiryOf (AC-8)", () => {
  const today = "2026-11-25";

  it("reads nothing without an expiry date", () => {
    expect(expiryOf(null, today)).toBeNull();
  });

  it.each([
    ["2027-02-24", { state: "valid" }],
    ["2027-02-23", { state: "expiring", daysLeft: 90 }],
    ["2026-11-26", { state: "expiring", daysLeft: 1 }],
    ["2026-11-25", { state: "today" }],
    ["2026-11-24", { state: "expired" }],
  ])("reads an expiry on %s", (expiresOn, expected) => {
    expect(expiryOf(expiresOn, today)).toEqual({ expiresOn, ...expected });
  });
});

describe("launchWarningsOf (AC-11)", () => {
  const complete: LaunchFacts = {
    approvals: [
      { kind: "rera", expiresOn: "2028-01-01" },
      { kind: "na_order", expiresOn: null },
      { kind: "layout_approval", expiresOn: null },
    ],
    address: { district: "Ahmedabad", state: "GJ", pin: "382330" },
    ownerCount: 2,
    today: "2026-11-25",
  };

  it("warns about nothing on a complete record", () => {
    expect(launchWarningsOf(complete)).toEqual([]);
  });

  it("warns about every gap on an empty record", () => {
    expect(
      launchWarningsOf({
        approvals: [],
        address: { district: null, state: null, pin: null },
        ownerCount: 0,
        today: "2026-11-25",
      }),
    ).toEqual(["no_rera", "no_na_order", "no_layout", "address_incomplete", "no_owners"]);
  });

  it.each([
    ["2026-11-24", "rera_expired"],
    ["2026-11-25", "rera_expiring"],
    ["2027-02-23", "rera_expiring"],
  ] as const)("warns about a RERA approval expiring on %s", (expiresOn, warning) => {
    expect(
      launchWarningsOf({ ...complete, approvals: [{ kind: "rera", expiresOn }, ...complete.approvals.slice(1)] }),
    ).toEqual([warning]);
  });

  it("calls an address without a district, state, or PIN incomplete", () => {
    for (const gap of ["district", "state", "pin"] as const) {
      expect(launchWarningsOf({ ...complete, address: { ...complete.address, [gap]: null } })).toEqual([
        "address_incomplete",
      ]);
    }
  });
});

describe("siteAddressParts (AC-4)", () => {
  const empty: SiteAddress = { line: null, locality: null, taluka: null, district: null, state: null, pin: null };
  const names = (state: string) => (state === "GJ" ? "Gujarat" : state);

  it("lists the filled parts in order, the state by name with the PIN after it", () => {
    expect(
      siteAddressParts(
        {
          line: "Survey 214",
          locality: "Nana Chiloda",
          taluka: "Dehgam",
          district: "Ahmedabad",
          state: "GJ",
          pin: "382330",
        },
        names,
      ),
    ).toEqual(["Survey 214", "Nana Chiloda", "Dehgam", "Ahmedabad", "Gujarat 382330"]);
  });

  it("skips empty and blank parts, and gives nothing for an empty address", () => {
    expect(siteAddressParts(empty, names)).toEqual([]);
    expect(siteAddressParts({ ...empty, line: "  ", district: "Ahmedabad", pin: "382330" }, names)).toEqual([
      "Ahmedabad",
      "382330",
    ]);
    expect(siteAddressParts({ ...empty, state: "GJ" }, names)).toEqual(["Gujarat"]);
  });

  it("prints a code outside the list as stored", () => {
    expect(siteAddressParts({ ...empty, state: "ZZ" }, names)).toEqual(["ZZ"]);
  });

  it("knows the 36 states and union territories, once each", () => {
    expect(INDIAN_STATES).toHaveLength(36);
    expect(new Set(INDIAN_STATES).size).toBe(36);
  });
});

describe("parseCoordinates (AC-5)", () => {
  const found = (lat: string, lng: string) => ({ kind: "found", lat, lng });

  it.each([
    ["23.0225, 72.5714", found("23.022500", "72.571400")],
    ["  23.0225,72.5714  ", found("23.022500", "72.571400")],
    ["-33.8688, 151.2093", found("-33.868800", "151.209300")],
    ["23.12345678, 72.98765432", found("23.123457", "72.987654")],
    ["https://www.google.com/maps/@23.0225,72.5714,15z", found("23.022500", "72.571400")],
    [
      "https://www.google.com/maps/place/Nana+Chiloda/@23.02,72.57,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d23.0225!4d72.5714",
      found("23.022500", "72.571400"),
    ],
    ["https://maps.google.com/?q=23.0225,72.5714", found("23.022500", "72.571400")],
    ["https://www.google.com/maps/search/?api=1&query=23.0225%2C72.5714", found("23.022500", "72.571400")],
    ["https://maps.google.co.in/maps?ll=23.0225,72.5714&z=15", found("23.022500", "72.571400")],
    ["www.google.com/maps/@23.0225,72.5714,15z", found("23.022500", "72.571400")],
  ])("reads %s", (text, expected) => {
    expect(parseCoordinates(text)).toEqual(expected);
  });

  it("asks for the full link when given a short one", () => {
    expect(parseCoordinates("https://maps.app.goo.gl/AbCdEf123")).toEqual({ kind: "short_link" });
    expect(parseCoordinates("goo.gl/maps/xyz")).toEqual({ kind: "short_link" });
  });

  it("refuses coordinates out of range", () => {
    expect(parseCoordinates("91, 72.5")).toEqual({ kind: "out_of_range" });
    expect(parseCoordinates("23.02, -180.5")).toEqual({ kind: "out_of_range" });
    expect(parseCoordinates("https://www.google.com/maps/@123.4,72.5,15z")).toEqual({ kind: "out_of_range" });
  });

  it("calls anything else unreadable, and blank empty", () => {
    for (const text of ["Nana Chiloda", "23.0225", "23.02; 72.57", "https://example.com/@23.02,72.57", "https://%"]) {
      expect(parseCoordinates(text)).toEqual({ kind: "unreadable" });
    }
    expect(parseCoordinates("https://www.google.com/maps/place/Ahmedabad")).toEqual({ kind: "unreadable" });
    expect(parseCoordinates("   ")).toEqual({ kind: "empty" });
  });
});

describe("the record's values (AC-3, AC-6, AC-19)", () => {
  it("fixes decimals to their column's places", () => {
    expect(fixedDecimal("1200", 2)).toBe("1200.00");
    expect(fixedDecimal("01200.5", 2)).toBe("1200.50");
    expect(fixedDecimal("0.5", 2)).toBe("0.50");
    expect(fixedDecimal("-23.0225", 6)).toBe("-23.022500");
  });

  it("takes an area above 0 with up to 2 decimal places", () => {
    expect(["1", "52000.5", "52000.25"].every(isSiteArea)).toBe(true);
    expect(["0", "0.00", "-5", "1.234", "1,200", "", "1e5"].some(isSiteArea)).toBe(false);
  });

  it("takes slugs of lowercase words joined by single dashes", () => {
    expect(["aladdin-park", "phase2", "a-1-b"].every((slug) => SITE_SLUG_PATTERN.test(slug))).toBe(true);
    expect(["Aladdin", "-park", "park-", "a--b", "a b", ""].some((slug) => SITE_SLUG_PATTERN.test(slug))).toBe(false);
  });

  it("finds a repeated survey number ignoring case", () => {
    expect(surveyRepeatAt(["214", "215/A", "216"])).toBe(-1);
    expect(surveyRepeatAt(["214", "215/A", "215/a"])).toBe(2);
  });

  const site = {
    name: "Aladdin Park",
    code: "AP",
    slug: "aladdin-park",
    address: { line: "Survey 214", locality: null, taluka: null, district: "Ahmedabad", state: "GJ", pin: "382330" },
    location: { lat: "23.022500", lng: "72.571400" },
    totalAreaSqft: "52000.00",
    surveyNumbers: ["214", "215"],
  };

  it("reads each card from the profile, and compares decimals at their places", () => {
    expect(cardReadOf("address", site)).toEqual({
      card: "address",
      values: { ...site.address, lat: "23.022500", lng: "72.571400" },
    });
    const land = cardReadOf("land", site);
    expect(
      sameCardRead(land, { card: "land", values: { totalAreaSqft: "52000", surveyNumbers: ["214", "215"] } }),
    ).toBe(true);
    expect(
      sameCardRead(land, { card: "land", values: { totalAreaSqft: "52000", surveyNumbers: ["215", "214"] } }),
    ).toBe(false);
    expect(
      sameCardRead(cardReadOf("address", site), {
        card: "address",
        values: { ...site.address, lat: "23.0225", lng: "72.5714" },
      }),
    ).toBe(true);
    expect(sameCardRead(cardReadOf("details", site), { card: "details", values: { ...site, name: "Other" } })).toBe(
      false,
    );
    expect(sameCardRead(cardReadOf("details", site), land)).toBe(false);
  });
});

describe("approvalRefusalOf (AC-7)", () => {
  const today = "2026-11-25";
  const row = (patch: Partial<ApprovalDraft> = {}): ApprovalDraft => ({
    kind: "other",
    label: "Fire NOC",
    number: "F-1",
    issuedOn: null,
    expiresOn: null,
    ...patch,
  });

  it("passes a valid list", () => {
    expect(
      approvalRefusalOf(
        [
          row({ kind: "rera", label: null, issuedOn: today, expiresOn: today }),
          row({ kind: "na_order", label: null }),
          row(),
          row({ label: "Water" }),
        ],
        today,
      ),
    ).toBeNull();
  });

  it("names the first row that cannot be saved", () => {
    expect(approvalRefusalOf([row({ kind: "rera", label: null }), row({ kind: "rera", label: null })], today)).toEqual({
      outcome: "duplicate_kind",
      rowIndex: 1,
    });
    expect(approvalRefusalOf([row(), row({ label: "fire noc" })], today)).toEqual({
      outcome: "duplicate_label",
      rowIndex: 1,
    });
    expect(approvalRefusalOf([row(), row({ label: "Water", issuedOn: "2026-11-26" })], today)).toEqual({
      outcome: "issued_in_future",
      rowIndex: 1,
    });
    expect(approvalRefusalOf([row({ issuedOn: "2026-01-10", expiresOn: "2026-01-09" })], today)).toEqual({
      outcome: "expiry_before_issue",
      rowIndex: 0,
    });
  });

  it("allows an expiry with no issue date, and an expiry already past", () => {
    expect(approvalRefusalOf([row({ expiresOn: "2020-01-01" })], today)).toBeNull();
  });
});

describe("owner shares (AC-9)", () => {
  it("adds shares as whole hundredths, so thirds never round up to 100", () => {
    expect(hundredthsOf("60")).toBe(6000);
    expect(hundredthsOf("33.3")).toBe(3330);
    expect(hundredthsOf(" 0.05 ")).toBe(5);
    expect(sharesTotalOf([{ sharePct: "33.33" }, { sharePct: "33.33" }, { sharePct: "33.33" }])).toBe(9999);
    expect(sharesTotalOf([{ sharePct: "33.34" }, { sharePct: "33.33" }, { sharePct: "33.33" }])).toBe(10_000);
    // A share still being typed counts as nothing.
    expect(sharesTotalOf([{ sharePct: "60" }, { sharePct: "4." }, { sharePct: "" }])).toBe(6000);
  });

  it("prints hundredths with 2 decimal places", () => {
    expect(sharePctOf(9999)).toBe("99.99");
    expect(sharePctOf(10_500)).toBe("105.00");
    expect(sharePctOf(5)).toBe("0.05");
    expect(sharePctOf(0)).toBe("0.00");
  });

  it("takes a share above 0, at most 100, with up to 2 decimal places", () => {
    for (const share of ["100", "100.00", "0.01", "60", "33.3", " 40.5 "]) expect(isSharePct(share), share).toBe(true);
    for (const share of ["0", "0.00", "100.01", "101", "33.333", "-5", "1e2", "", ".5", "5.", "1,000"]) {
      expect(isSharePct(share), share).toBe(false);
    }
  });

  it("refuses the same person twice, a stranger, and a total other than 100.00", () => {
    const landOwners = new Set(["a", "b", "c"]);
    expect(ownersRefusalOf([], landOwners)).toBeNull();
    expect(
      ownersRefusalOf(
        [
          { userId: "a", sharePct: "60" },
          { userId: "b", sharePct: "40.00" },
        ],
        landOwners,
      ),
    ).toBeNull();
    expect(
      ownersRefusalOf(
        [
          { userId: "a", sharePct: "50" },
          { userId: "b", sharePct: "25" },
          { userId: "a", sharePct: "25" },
        ],
        landOwners,
      ),
    ).toEqual({ outcome: "duplicate_owner", rowIndex: 2 });
    expect(
      ownersRefusalOf(
        [
          { userId: "a", sharePct: "50" },
          { userId: "x", sharePct: "25" },
          { userId: "y", sharePct: "25" },
        ],
        landOwners,
      ),
    ).toEqual({ outcome: "not_land_owner", userIds: ["x", "y"] });
    expect(
      ownersRefusalOf(
        ["a", "b", "c"].map((userId) => ({ userId, sharePct: "33.33" })),
        landOwners,
      ),
    ).toEqual({ outcome: "shares_not_100", totalPct: "99.99" });
    expect(ownersRefusalOf([{ userId: "a", sharePct: "100" }], landOwners)).toBeNull();
  });
});
