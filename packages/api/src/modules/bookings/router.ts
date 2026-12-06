import { router, siteProcedure } from "../../index";
import { changePlan } from "../payments/change-plan";
import { collectPayment } from "../payments/collect";
import { bookingDetail } from "../payments/detail";
import { searchBookings } from "../payments/dues";
import { bookingDetailInput, bookingSearchInput, changePlanInput, collectInput } from "../payments/schema";
import { createBooking, listBookings } from "./bookings";
import { claimHold, holdForBuyer, listActiveHolds, releaseHold } from "./holds";
import { extendHold } from "./extend";
import { recordToken } from "./tokens";
import { logReprint, receiptOf } from "./receipts";
import {
  claimInput,
  createBookingInput,
  createForBuyerInput,
  extendInput,
  listActiveHoldsInput,
  listBookingsInput,
  paymentInput,
  recordTokenInput,
  releaseInput,
} from "./schema";

// Expected business results come back as a typed `outcome` union, never as an error (spec 0005).

export const holdsRouter = router({
  /** A customer (or staff, for their own customer row) holds an Available plot (AC-1 to AC-3). */
  claim: siteProcedure("plot.select")
    .input(claimInput)
    .mutation(({ ctx, input }) => claimHold(ctx, input)),
  /** Staff hold an Available plot for a walk in buyer found by mobile (AC-4). */
  createForBuyer: siteProcedure("plot.hold")
    .input(createForBuyerInput)
    .mutation(({ ctx, input }) => holdForBuyer(ctx, input)),
  /** Staff release any active hold with a reason; a customer, only their own (AC-9). */
  release: siteProcedure("hold.release")
    .input(releaseInput)
    .mutation(({ ctx, input }) => releaseHold(ctx, input)),
  /** Staff take the site's fixed token in cash on an active hold, with its receipt (spec 0016, AC-4). */
  recordToken: siteProcedure("payment.record")
    .input(recordTokenInput)
    .mutation(({ ctx, input }) => recordToken(ctx, input)),
  /** A builder admin moves an active hold's deadline later, with a note (spec 0016, AC-6). */
  extend: siteProcedure("hold.extend")
    .input(extendInput)
    .mutation(({ ctx, input }) => extendHold(ctx, input)),
  /** Active holds on the site, newest first: the counter queue and the plot panel (AC-12, AC-18). */
  listActive: siteProcedure("hold.view")
    .input(listActiveHoldsInput)
    .query(({ ctx, input }) => listActiveHolds(ctx, input)),
});

export const bookingsRouter = router({
  /** Staff book a hold, or an Available plot for a walk in buyer, with the booking cash (AC-5 to AC-8). */
  create: siteProcedure("booking.create")
    .input(createBookingInput)
    .mutation(({ ctx, input }) => createBooking(ctx, input)),
  /** The site's bookings in every status, newest first, as each role may see them (AC-12). */
  list: siteProcedure("booking.view")
    .input(listBookingsInput)
    .query(({ ctx, input }) => listBookings(ctx, input)),
  /** One booking with its plan, schedule, totals, payments, and plan history (spec 0011, AC-11). */
  detail: siteProcedure("booking.view")
    .input(bookingDetailInput)
    .query(({ ctx, input }) => bookingDetail(ctx, input)),
  /** The Collect payment tab's search: up to 20 bookings in every status, newest first (spec 0011, AC-12). */
  search: siteProcedure("payment.record")
    .input(bookingSearchInput)
    .query(({ ctx, input }) => searchBookings(ctx, input)),
  /** A builder admin moves a booking to another plan or typed rows, or sets a first plan (spec 0011, AC-8 to AC-10). */
  changePlan: siteProcedure("booking.change_plan")
    .input(changePlanInput)
    .mutation(({ ctx, input }) => changePlan(ctx, input)),
});

export const paymentsRouter = router({
  /** Staff take cash toward an active booking with a plan, applied oldest first (spec 0011, AC-5). */
  collect: siteProcedure("payment.record")
    .input(collectInput)
    .mutation(({ ctx, input }) => collectPayment(ctx, input)),
  /** A booking amount or installment receipt, always a duplicate (AC-11). */
  receipt: siteProcedure("payment.view")
    .input(paymentInput)
    .query(({ ctx, input }) => receiptOf(ctx, input)),
  /** Records a duplicate print as `receipt.reprinted` before staff print it (AC-11, AC-13). */
  logReprint: siteProcedure("payment.record")
    .input(paymentInput)
    .mutation(({ ctx, input }) => logReprint(ctx, input)),
});
