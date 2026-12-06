import { describe, expect, it } from "vitest";

import {
  editRefusal,
  feeOf,
  formatRegistrationNumber,
  kycBasicsOf,
  laterEnded,
  launchTimesProblem,
  missingForPublish,
  pageStateOf,
  passClosedReason,
  passQrText,
  phaseOf,
  selectionOpensAt,
  selectionsLeftToBuy,
  selectionsOfFee,
  windowRefusal,
  type LaunchStatus,
  type LaunchValues,
  type SiteLaunches,
} from "./rules";

// Spec 0018: the launch rules the server enforces and the screens show.

/** 23 January 2027, 11:00 India time (05:30 UTC), the sample launch's start. */
const START = new Date("2027-01-23T05:30:00.000Z");
const ONLINE_CLOSES = new Date("2027-01-22T14:30:00.000Z"); // 20:00 India time the evening before
const DEADLINE = new Date("2027-01-23T12:30:00.000Z"); // 18:00 India time on the day
const minutes = (from: Date, n: number) => new Date(from.getTime() + n * 60_000);

const PUBLISHED = { status: "published" as LaunchStatus, startsAt: START, onlineClosesAt: ONLINE_CLOSES };
const BEFORE_CLOSE = minutes(ONLINE_CLOSES, -1);
const COUNTER_ONLY = minutes(ONLINE_CLOSES, 1);
const PREVIEW = minutes(START, 5);
const SELECTION = minutes(START, 10);

describe("phaseOf", () => {
  it("is online before online close, counter only to the start, preview for 10 minutes, then selection", () => {
    expect(phaseOf(PUBLISHED, BEFORE_CLOSE)).toBe("online");
    expect(phaseOf(PUBLISHED, ONLINE_CLOSES)).toBe("counter_only");
    expect(phaseOf(PUBLISHED, minutes(START, -1))).toBe("counter_only");
    expect(phaseOf(PUBLISHED, START)).toBe("preview");
    expect(phaseOf(PUBLISHED, minutes(SELECTION, -1))).toBe("preview");
    expect(phaseOf(PUBLISHED, SELECTION)).toBe("selection");
    expect(selectionOpensAt(START)).toEqual(SELECTION);
  });
});

describe("launchTimesProblem (AC-2, AC-3)", () => {
  const times = { startsAt: START, onlineClosesAt: ONLINE_CLOSES, cashDeadlineAt: DEADLINE };
  const now = new Date("2026-12-02T05:30:00.000Z");

  it("accepts the sample launch's times", () => {
    expect(launchTimesProblem(times, now, { complete: true })).toBeNull();
  });

  it("names the first broken rule", () => {
    expect(launchTimesProblem(times, minutes(START, 1), { complete: true })).toBe("start_in_past");
    expect(launchTimesProblem({ ...times, onlineClosesAt: minutes(START, 1) }, now, { complete: true })).toBe(
      "online_after_start",
    );
    expect(launchTimesProblem({ ...times, cashDeadlineAt: minutes(START, 9) }, now, { complete: true })).toBe(
      "deadline_too_early",
    );
    // 23 Jan 2027 at 23:59 is fine; 24 Jan at 00:00 India time is the next India day.
    expect(
      launchTimesProblem({ ...times, cashDeadlineAt: new Date("2027-01-23T18:29:00.000Z") }, now, { complete: true }),
    ).toBeNull();
    expect(
      launchTimesProblem({ ...times, cashDeadlineAt: new Date("2027-01-23T18:30:00.000Z") }, now, { complete: true }),
    ).toBe("deadline_other_day");
  });

  it("lets a draft keep a past start, and checks only the pairs that are set", () => {
    expect(launchTimesProblem(times, minutes(START, 60), { complete: false })).toBeNull();
    expect(
      launchTimesProblem({ startsAt: null, onlineClosesAt: START, cashDeadlineAt: null }, now, { complete: false }),
    ).toBeNull();
    expect(
      launchTimesProblem({ startsAt: START, onlineClosesAt: minutes(START, 1), cashDeadlineAt: null }, now, {
        complete: false,
      }),
    ).toBe("online_after_start");
  });
});

describe("missingForPublish (AC-2)", () => {
  it("lists the fields publish needs that are not set", () => {
    const values: LaunchValues = {
      startsAt: START,
      onlineClosesAt: null,
      cashDeadlineAt: DEADLINE,
      feePerSelectionPaise: null,
      maxSelections: 5,
      venueName: null,
      venueAddress: null,
      officeMobile: "9876500000",
    };
    expect(missingForPublish(values)).toEqual(["onlineClosesAt", "feePerSelectionPaise"]);
  });
});

describe("pageStateOf (AC-5, the page state table)", () => {
  const none: SiteLaunches = { current: null, latestEnded: null };
  const published: SiteLaunches = { current: { ...PUBLISHED, status: "published" }, latestEnded: null };
  const draft: SiteLaunches = { current: { status: "draft", startsAt: null, onlineClosesAt: null }, latestEnded: null };

  it("puts a Closed or Sold out site first, whatever the launch", () => {
    expect(pageStateOf("closed", published, BEFORE_CLOSE, true)).toBe("site_closed");
    expect(pageStateOf("sold_out", published, BEFORE_CLOSE, true)).toBe("sold_out");
  });

  it("follows a published launch's phase, and the switch while online", () => {
    expect(pageStateOf("pre_launch", published, BEFORE_CLOSE, true)).toBe("open");
    expect(pageStateOf("launched", published, BEFORE_CLOSE, false)).toBe("office_only");
    expect(pageStateOf("pre_launch", published, COUNTER_ONLY, true)).toBe("online_closed");
    expect(pageStateOf("pre_launch", published, PREVIEW, true)).toBe("under_way");
    expect(pageStateOf("pre_launch", published, SELECTION, true)).toBe("under_way");
  });

  it("says not open for a draft, even after a cancelled launch, and for none", () => {
    expect(pageStateOf("pre_launch", { ...draft, latestEnded: "cancelled" }, BEFORE_CLOSE, true)).toBe("not_open");
    expect(pageStateOf("pre_launch", none, BEFORE_CLOSE, true)).toBe("not_open");
  });

  it("names how the latest ended launch ended when none is live", () => {
    expect(pageStateOf("launched", { current: null, latestEnded: "cancelled" }, BEFORE_CLOSE, true)).toBe("cancelled");
    expect(pageStateOf("launched", { current: null, latestEnded: "closed" }, BEFORE_CLOSE, true)).toBe("ended");
  });
});

describe("laterEnded (AC-5, AC-15: the latest ended launch)", () => {
  type Ended = { status: LaunchStatus; closedAt: Date | null; cancelledAt: Date | null };
  const closed: Ended = { status: "closed", closedAt: new Date("2026-12-20T10:00:00.000Z"), cancelledAt: null };
  const cancelledAt = (iso: string): Ended => ({ status: "cancelled", closedAt: null, cancelledAt: new Date(iso) });

  it("keeps whichever ended last, a cancel after a close too", () => {
    expect(laterEnded(closed, cancelledAt("2026-12-21T09:00:00.000Z"))?.status).toBe("cancelled");
    expect(laterEnded(closed, cancelledAt("2026-12-19T09:00:00.000Z"))?.status).toBe("closed");
  });

  it("keeps the one there is, or none", () => {
    expect(laterEnded(closed, null)).toBe(closed);
    expect(laterEnded(null, cancelledAt("2026-12-19T09:00:00.000Z"))?.status).toBe("cancelled");
    expect(laterEnded(null, null)).toBeNull();
  });
});

describe("windowRefusal (the windows and refusals table)", () => {
  const at = (status: LaunchStatus) => ({ ...PUBLISHED, status });

  it("closes every call on a draft or no launch, a cancelled one, and a closed one", () => {
    for (const call of ["register_online", "register_counter", "record_fee"] as const) {
      expect(windowRefusal(call, null, BEFORE_CLOSE), call).toBe("not_published");
      expect(windowRefusal(call, at("draft"), BEFORE_CLOSE), call).toBe("not_published");
      expect(windowRefusal(call, at("cancelled"), BEFORE_CLOSE), call).toBe("cancelled");
      expect(windowRefusal(call, at("closed"), BEFORE_CLOSE), call).toBe("ended");
    }
    expect(windowRefusal("reissue_pass", at("cancelled"), BEFORE_CLOSE)).toBe("cancelled");
  });

  it("opens each call for its own phases of a published launch", () => {
    const cells = [
      ["register_online", [null, "online_closed", "started", "started"]],
      ["register_counter", [null, null, "started", "started"]],
      ["record_fee", [null, null, null, "selection_open"]],
      ["reissue_pass", [null, null, null, null]],
    ] as const;
    for (const [call, expected] of cells) {
      const got = [BEFORE_CLOSE, COUNTER_ONLY, PREVIEW, SELECTION].map((now) => windowRefusal(call, PUBLISHED, now));
      expect(got, call).toEqual(expected);
    }
  });
});

describe("editRefusal (AC-3, AC-4)", () => {
  it("edits a draft any time and a published launch until its start; never an ended one", () => {
    expect(editRefusal({ status: "draft", startsAt: START }, SELECTION)).toBeNull();
    expect(editRefusal({ status: "published", startsAt: START }, minutes(START, -1))).toBeNull();
    expect(editRefusal({ status: "published", startsAt: START }, START)).toBe("started");
    expect(editRefusal({ status: "cancelled", startsAt: START }, BEFORE_CLOSE)).toBe("not_editable");
    expect(editRefusal({ status: "closed", startsAt: START }, BEFORE_CLOSE)).toBe("not_editable");
  });
});

describe("KYC basics and fees (AC-12, AC-14)", () => {
  it("lists what a buyer lacks, in order, and treats a blank address as none", () => {
    expect(kycBasicsOf({ address: "7 Lake View", hasAadhaar: true, consentActive: true })).toEqual([]);
    expect(kycBasicsOf({ address: "  ", hasAadhaar: false, consentActive: false })).toEqual([
      "address",
      "aadhaar",
      "consent",
    ]);
    expect(kycBasicsOf({ address: "7 Lake View", hasAadhaar: true, consentActive: false })).toEqual(["consent"]);
  });

  it("prices selections, counts what is left under the cap, and numbers registrations", () => {
    // A customer who paid ₹300 at ₹100 per selection bought 3 selections.
    expect(feeOf(3, 10_000n)).toBe(30_000n);
    expect(selectionsLeftToBuy(5, 3)).toBe(2);
    expect(selectionsLeftToBuy(3, 5)).toBe(0);
    expect(formatRegistrationNumber("AP", 42n)).toBe("AP/REG/0042");
    expect(formatRegistrationNumber("AP", 12345n)).toBe("AP/REG/12345");
    expect(passQrText("abcdefghijklmnopqrstuv")).toBe("SSP1:abcdefghijklmnopqrstuv");
  });

  it("reads what a fee bought back from its amount, the inverse of feeOf (AC-9, AC-15)", () => {
    expect(selectionsOfFee(30_000n, 10_000n)).toBe(3);
    expect(selectionsOfFee(feeOf(20, 10_000_000n), 10_000_000n)).toBe(20);
  });
});

describe("passClosedReason (AC-14: no pass once the launch is cancelled or closed)", () => {
  it("names cancelled and ended, and nothing while the launch is published", () => {
    expect(passClosedReason("cancelled")).toBe("cancelled");
    expect(passClosedReason("closed")).toBe("ended");
    expect(passClosedReason("published")).toBeNull();
  });
});
