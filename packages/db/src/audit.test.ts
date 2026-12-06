import { describe, expect, it, vi } from "vitest";

import { auditedTransaction, setAuditContext } from "./audit";
import type { Database, Transaction } from "./index";

// The audit context in TypeScript (spec 0006, AC-5): what setAuditContext binds and when. The
// triggers that read it run in audit.pg.test.ts.

/** A transaction that records each raw statement in order, with its bound values. */
function recordingTransaction({ failFirst = false } = {}) {
  const statements: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRaw: vi.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (failFirst && statements.length === 0) throw new Error("connection lost");
      statements.push({ sql: sql.join("?"), values });
      return 1;
    }),
  };
  return { tx: tx as unknown as Transaction, statements };
}

/** A client whose `$transaction(fn, options)` runs fn with the given transaction. */
function clientWith(tx: Transaction) {
  const $transaction = vi.fn(async (work: (tx: Transaction) => Promise<unknown>, _options?: unknown) => work(tx));
  return { db: { $transaction } as unknown as Database, $transaction };
}

describe("setAuditContext (AC-5)", () => {
  it("sets all six settings in one statement, each for the current transaction only", async () => {
    const { tx, statements } = recordingTransaction();

    await setAuditContext(tx, {
      actorType: "user",
      actorId: "user-1",
      superAdmin: true,
      action: "site.edit",
      requestId: "request-1",
      reason: "plan fix",
    });

    expect(statements).toHaveLength(1);
    for (const setting of ["actor_type", "actor_id", "super_admin", "action", "request_id", "reason"]) {
      expect(statements[0]!.sql).toContain(`set_config('audit.${setting}', ?, true)`);
    }
    expect(statements[0]!.values).toEqual(["user", "user-1", "true", "site.edit", "request-1", "plan fix"]);
  });

  it("writes a missing super admin flag as false, and a missing action, request id, and reason as empty", async () => {
    const { tx, statements } = recordingTransaction();

    await setAuditContext(tx, { actorType: "system", actorId: "script:seed" });

    expect(statements[0]!.values).toEqual(["system", "script:seed", "false", "", "", ""]);
  });
});

describe("auditedTransaction (AC-5)", () => {
  it("labels the transaction before the work's first statement, and returns what the work returns", async () => {
    const { tx, statements } = recordingTransaction();
    const { db, $transaction } = clientWith(tx);

    const result = await auditedTransaction(
      db,
      { actorType: "system", actorId: "job:maintenance:files-sweep", action: "job:maintenance:files-sweep" },
      async (inner) => {
        await inner.$executeRaw`DELETE FROM stored_file WHERE id = ${"file-1"}`;
        return "swept";
      },
      { timeout: 5_000 },
    );

    expect(result).toBe("swept");
    expect(statements.map((statement) => statement.values[0])).toEqual(["system", "file-1"]);
    expect($transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 5_000 });
  });

  it("runs none of the work when the context cannot be set, so no write goes unlabelled", async () => {
    const { tx } = recordingTransaction({ failFirst: true });
    const { db } = clientWith(tx);
    const work = vi.fn(async () => "written");

    await expect(auditedTransaction(db, { actorType: "system", actorId: "script:seed" }, work)).rejects.toThrow(
      "connection lost",
    );
    expect(work).not.toHaveBeenCalled();
  });
});
