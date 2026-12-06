import { randomUUID } from "node:crypto";

import { createFixtureClient } from "@site-saathi/db/test/database";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { nextNumber } from "./numbering";

// 50 concurrent transactions share this pool; each waits its turn on the sequence row lock.
const db = createFixtureClient({ poolMax: 20 });
const QUEUE = { maxWait: 20_000, timeout: 20_000 };

afterAll(async () => {
  await db.$disconnect();
});

let tenantId: string;

beforeEach(async () => {
  tenantId = (await db.tenant.create({ data: { name: `Numbering ${randomUUID()}` } })).id;
});

const take = (scope: string, tenant = tenantId) =>
  db.$transaction((tx) => nextNumber(tx, { tenantId: tenant, scope }), QUEUE);

describe("nextNumber", () => {
  it("starts a new scope at 1 and counts up by one", async () => {
    expect([await take("receipt"), await take("receipt"), await take("receipt")]).toEqual([1n, 2n, 3n]);
  });

  it("keeps separate counts per scope and per tenant", async () => {
    const otherTenant = (await db.tenant.create({ data: { name: `Numbering ${randomUUID()}` } })).id;
    await take("receipt:site-a:2026-27");
    await take("receipt:site-a:2026-27");
    expect(await take("receipt:site-b:2026-27")).toBe(1n);
    expect(await take("receipt:site-a:2026-27", otherTenant)).toBe(1n);
    expect(await take("receipt:site-a:2026-27")).toBe(3n);
  });

  it("hands 50 concurrent transactions the numbers 1 to 50 with no repeats or gaps (AC-9)", async () => {
    const values = await Promise.all(Array.from({ length: 50 }, () => take("booking")));
    expect(values.map(Number).toSorted((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("gives a rolled back transaction's number to the next caller, leaving no gap (AC-9)", async () => {
    await take("receipt");
    await expect(
      db.$transaction(async (tx) => {
        await nextNumber(tx, { tenantId, scope: "receipt" });
        throw new Error("the payment insert failed");
      }),
    ).rejects.toThrow("the payment insert failed");
    expect(await take("receipt")).toBe(2n);
  });

  it("fails for a tenant that does not exist", async () => {
    await expect(take("receipt", randomUUID())).rejects.toThrow();
  });
});
