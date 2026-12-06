import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrainContext, WideEvent } from "evlog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { confirmingFsDrain } from "./audit-export";

// The confirming drain (spec 0006, AC-11): evlog's fs drain swallows its own write errors, so this
// check is all that stops a line that never reached the file from being marked as exported.
// audit-export.pg.test.ts runs the whole export against Postgres.

type Written = Parameters<Parameters<typeof confirmingFsDrain>[1]>[0];

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "audit-drain-"));
  // Only the clock: the drain and evlog both name the file by today's UTC date.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-25T10:00:00.000Z"));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const signedEvent = (hash: string) =>
  ({
    timestamp: "2026-10-25T10:00:00.000Z",
    level: "info",
    audit: { action: "plot.update", outcome: "success", context: { auditEventId: "e1" }, hash },
  }) as unknown as WideEvent;

async function drainInto(target: string, event: WideEvent): Promise<Written[]> {
  const outcomes: Written[] = [];
  await confirmingFsDrain(target, (written) => outcomes.push(written))({ event } as DrainContext);
  return outcomes;
}

describe("confirmingFsDrain (AC-11)", () => {
  it("confirms a line once today's file grew by exactly that line, and hands back the line's hash", async () => {
    const event = signedEvent("hash-1");

    const outcomes = await drainInto(dir, event);

    expect(outcomes).toEqual([{ ok: true, hash: "hash-1" }]);
    expect(await readFile(join(dir, "2026-10-25.jsonl"), "utf8")).toBe(`${JSON.stringify(event)}\n`);
  });

  it("confirms each line on its own as the day's file grows", async () => {
    const outcomes = [
      ...(await drainInto(dir, signedEvent("hash-1"))),
      ...(await drainInto(dir, signedEvent("hash-2"))),
    ];

    expect(outcomes).toEqual([
      { ok: true, hash: "hash-1" },
      { ok: true, hash: "hash-2" },
    ]);
  });

  it("reports a line as not written when the folder cannot take it, though evlog swallows the error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const blocked = join(dir, "a-file-not-a-folder");
    await writeFile(blocked, "");

    const outcomes = await drainInto(blocked, signedEvent("hash-1"));

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      ok: false,
      error: expect.objectContaining({ message: expect.stringMatching(/grew by 0 bytes/) }),
    });
  });

  it("reports a line with no hash as not written, since nothing could chain from it", async () => {
    const unsigned = {
      timestamp: "2026-10-25T10:00:00.000Z",
      level: "info",
      audit: { action: "plot.update" },
    } as unknown as WideEvent;

    const outcomes = await drainInto(dir, unsigned);

    expect(outcomes).toEqual([{ ok: false, error: expect.objectContaining({ message: "the line has no hash" }) }]);
  });
});
