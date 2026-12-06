import { router, siteProcedure } from "../../index";
import { listDueRefunds } from "./list";
import { recordRefund } from "./record";
import { listDueInput, recordRefundInput } from "./schema";

// Spec 0016: paying back tokens is counter cash, so it sits with `payment.record` (staff and builder admins).

export const refundsRouter = router({
  /** The site's tokens to pay back, newest ended first, searchable, with the count for the tab (AC-8). */
  listDue: siteProcedure("payment.record")
    .input(listDueInput)
    .query(({ ctx, input }) => listDueRefunds(ctx, input)),
  /** Staff pay back a Refund due token in cash, with its refund receipt (AC-9). */
  record: siteProcedure("payment.record")
    .input(recordRefundInput)
    .mutation(({ ctx, input }) => recordRefund(ctx, input)),
});
