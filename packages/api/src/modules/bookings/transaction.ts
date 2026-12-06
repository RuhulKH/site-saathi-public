import type { Database, Transaction } from "@site-saathi/db";

import type { PlotWrite } from "./steps";

/**
 * An expected result that must leave nothing behind (`just_taken`, `hold_limit`, a replay, ...).
 * Thrown inside the transaction so Postgres rolls back everything written before it, the customer
 * row and the numbers included, then caught outside and returned as the outcome.
 */
export class OutcomeRollback<R> extends Error {
  constructor(readonly result: R) {
    super("outcome rollback");
    this.name = "OutcomeRollback";
  }
}

/** What a committed step changed: the result, and the plot rows its conditional writes returned. */
export type Committed<R> = { result: R; changed: readonly PlotWrite[] };

/**
 * One short audited transaction (`ctx.db.$transaction` sets the audit context first) that commits
 * only on success. `rollback(result)` ends it with no trace (no row, no audit entry, no event) and
 * returns that result; any other error rolls back and is thrown.
 */
export async function commitOnlySuccess<R>(
  db: Database,
  work: (tx: Transaction, rollback: (result: R) => never) => Promise<Committed<R>>,
): Promise<Committed<R>> {
  const rollback = (result: R): never => {
    throw new OutcomeRollback(result);
  };
  try {
    return await db.$transaction((tx) => work(tx, rollback));
  } catch (error) {
    if (error instanceof OutcomeRollback) return { result: error.result as R, changed: [] };
    throw error;
  }
}
