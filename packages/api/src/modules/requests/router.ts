import { router, siteProcedure, siteRequestProcedure } from "../../index";
import { createRequest } from "./create";
import { decideRequest } from "./decide";
import { decidableCount, listRequests } from "./list";
import { createRequestInput, decideRequestInput, listRequestsInput, withdrawRequestInput } from "./schema";
import { withdrawRequest } from "./withdraw";

// Reserved plot requests (spec 0014). Expected business results come back as a typed `outcome` union.

export const requestsRouter = router({
  /** A customer, broker, or staff member requests a Reserved or Owner share plot for a buyer (AC-6, AC-7). */
  create: siteRequestProcedure("booking.book_reserved")
    .input(createRequestInput)
    .mutation(({ ctx, input }) => createRequest(ctx, input)),
  /** A builder admin, or a land owner the rules allow, approves a request into a hold or rejects it (AC-10 to AC-14). */
  decide: siteProcedure("reserved_booking.decide")
    .input(decideRequestInput)
    .mutation(({ ctx, input }) => decideRequest(ctx, input)),
  /** Whoever sent a request, or the customer it is for, withdraws it while it is open (AC-13). */
  withdraw: siteRequestProcedure("booking.book_reserved")
    .input(withdrawRequestInput)
    .mutation(({ ctx, input }) => withdrawRequest(ctx, input)),
  /** The open requests the caller may decide: the Requests nav badge (AC-9). */
  decidableCount: siteProcedure("reserved_booking.decide").query(({ ctx }) => decidableCount(ctx)),
  /** A page of the site's requests, Open or Decided, as each role may see them (AC-9). */
  list: siteProcedure("request.view")
    .input(listRequestsInput)
    .query(({ ctx, input }) => listRequests(ctx, input)),
});
