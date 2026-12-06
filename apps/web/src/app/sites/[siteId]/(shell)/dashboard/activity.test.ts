import { describe, expect, it } from "vitest";

import { mergeActivity, type ActivityRow } from "./activity";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 9, minute));
const row = (kind: "hold" | "booking", id: string, minute: number) =>
  ({ kind, id, at: at(minute) }) as unknown as ActivityRow;
const ids = (rows: ActivityRow[]) => rows.map((entry) => entry.id);

// Spec 0005, AC-12: one list merging holds and bookings, newest first, paged.
describe("mergeActivity", () => {
  it("merges fully loaded lists newest first", () => {
    const holds = { rows: [row("hold", "h2", 50), row("hold", "h1", 10)], hasMore: false };
    const bookings = { rows: [row("booking", "b2", 40), row("booking", "b1", 20)], hasMore: false };
    expect(ids(mergeActivity([holds, bookings]))).toEqual(["h2", "b2", "b1", "h1"]);
  });

  it("holds back rows older than the oldest loaded row of a list that has more pages", () => {
    // Bookings have more pages after b1 (minute 30): the hold at minute 10 waits, since an
    // unloaded booking between minutes 10 and 30 would belong before it.
    const holds = { rows: [row("hold", "h2", 50), row("hold", "h1", 10)], hasMore: false };
    const bookings = { rows: [row("booking", "b2", 40), row("booking", "b1", 30)], hasMore: true };
    expect(ids(mergeActivity([holds, bookings]))).toEqual(["h2", "b2", "b1"]);
  });

  it("takes the newest of the cutoffs when both lists have more pages", () => {
    const holds = { rows: [row("hold", "h2", 50), row("hold", "h1", 35)], hasMore: true };
    const bookings = { rows: [row("booking", "b2", 40), row("booking", "b1", 20)], hasMore: true };
    expect(ids(mergeActivity([holds, bookings]))).toEqual(["h2", "b2", "h1"]);
  });

  it("shows a single list as it is, and nothing for none", () => {
    expect(ids(mergeActivity([{ rows: [row("booking", "b1", 5)], hasMore: true }]))).toEqual(["b1"]);
    expect(mergeActivity([])).toEqual([]);
  });
});
