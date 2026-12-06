import { router, siteProcedure } from "../../index";
import { allocate } from "./allocate";
import { listAllocations, listBrokers } from "./list";
import { remove } from "./remove";
import { allocateInput, removeInput } from "./schema";

export const allocationsRouter = router({
  /** Live allocations: every row with broker names for admins and staff, a broker's own rows only (spec 0015, AC-13). */
  list: siteProcedure("allocation.view").query(({ ctx }) => listAllocations(ctx)),
  /** The site's live brokers with their live plot counts, for admins and staff only (AC-1, AC-13). */
  brokers: siteProcedure("allocation.view").query(({ ctx }) => listBrokers(ctx)),
  /** A builder admin gives plots to a broker, Exclusive or Shared, with an optional expiry (AC-1 to AC-3, AC-6). */
  allocate: siteProcedure("plot.assign_broker")
    .input(allocateInput)
    .mutation(({ ctx, input }) => allocate(ctx, input)),
  /** A builder admin ends one broker's allocations on the picked plots, or every broker's (AC-4). */
  remove: siteProcedure("plot.assign_broker")
    .input(removeInput)
    .mutation(({ ctx, input }) => remove(ctx, input)),
});
