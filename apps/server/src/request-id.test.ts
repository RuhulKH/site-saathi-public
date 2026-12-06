import { evlog } from "evlog/hono";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { requestIdOf } from "./request-id";
import type { AppEnv } from "./types";

/** The parts of evlog's request logger requestIdOf touches, recording what it sets. */
function wideEvent(context: Record<string, unknown>) {
  const sets: Record<string, unknown>[] = [];
  const log = {
    getContext: () => context,
    set: (fields: Record<string, unknown>) => sets.push(fields),
  } as unknown as AppEnv["Variables"]["log"];
  return { log, sets };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("requestIdOf (spec 0006, request id)", () => {
  it("uses evlog's request id, so the entry leads back to the request's log line", () => {
    const { log, sets } = wideEvent({ requestId: "req-from-header" });

    expect(requestIdOf(log)).toBe("req-from-header");
    expect(sets).toEqual([]);
  });

  it("makes a new id when the wide event has none, and puts it on the wide event", () => {
    const { log, sets } = wideEvent({});

    const requestId = requestIdOf(log);

    expect(requestId).toMatch(UUID);
    expect(sets).toEqual([{ requestId }]);
  });

  it.each([
    ["empty", ""],
    ["not text", 42],
  ])("treats an %s request id as none", (_name, requestId) => {
    const { log, sets } = wideEvent({ requestId });

    const made = requestIdOf(log);

    expect(made).toMatch(UUID);
    expect(sets).toEqual([{ requestId: made }]);
  });

  it("makes a different id for each request", () => {
    expect(requestIdOf(wideEvent({}).log)).not.toBe(requestIdOf(wideEvent({}).log));
  });

  it.each(["abc-123", "A_b-9", "x".repeat(64)])("keeps a short safe id: %s", (requestId) => {
    const { log, sets } = wideEvent({ requestId });

    expect(requestIdOf(log)).toBe(requestId);
    expect(sets).toEqual([]);
  });

  it.each([
    ["65 characters", "x".repeat(65)],
    ["a name and a mobile", "Ravi Kumar 9876543210"],
    ["an email", "ravi@example.com"],
    ["a dot", "abc.123"],
    ["a line break", "abc\n123"],
    ["a letter outside ASCII", "abc-é1"],
  ])("replaces an id holding %s with a new one on the wide event (AC-13)", (_name, requestId) => {
    const { log, sets } = wideEvent({ requestId });

    const made = requestIdOf(log);

    expect(made).toMatch(UUID);
    expect(sets).toEqual([{ requestId: made }]);
  });

  it("gives every read in one request the same id when the client sent an unsafe one, through evlog's own middleware", async () => {
    const app = new Hono<AppEnv>();
    app.use(evlog({ drain: () => {} }));
    app.get("/", (c) => c.json([requestIdOf(c.get("log")), requestIdOf(c.get("log"))]));

    const unsafe = await app.request("/", { headers: { "x-request-id": "Ravi Kumar 9876543210" } });
    const safe = await app.request("/", { headers: { "x-request-id": "abc-123" } });

    const [first, second] = (await unsafe.json()) as string[];
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    expect(await safe.json()).toEqual(["abc-123", "abc-123"]);
  });
});
