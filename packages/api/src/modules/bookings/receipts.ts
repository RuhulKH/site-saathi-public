import type { Database } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { findInScopeOrThrow } from "../../access/find";
import type { AccessResolver } from "../../access/resolver";
import { userNames } from "../../access/users";
import { recordSiteEvent } from "../../audit/events";
import {
  refundSummarySchema,
  registrationFeeSummarySchema,
  scheduleSummarySchema,
  tokenSummarySchema,
  type ReceiptSummary,
} from "../payments/schema";
import { sizeOf } from "../plots/service";
import type { SiteAddress } from "../sites/rules";
import type { BookingContext } from "./context";

/** The plot fields a receipt prints. */
const PLOT_FIELDS = { number: true, widthFt: true, depthFt: true, areaSqft: true } as const;

/** What the A5 receipt prints (spec 0005, AC-11). Rebuilt from rows until #33 stores receipts as files. */
export type ReceiptData = {
  /** `original` only in a new booking's or token's response; every other print is a labelled duplicate. */
  copy: "original" | "duplicate";
  /**
   * Spec 0011: what the cash was for, so the amount line reads "Booking amount" or "Installment". Spec 0016: a token
   * taken on a hold, or a refund paying one back, which belong to no booking. Spec 0018: a launch registration fee.
   */
  purpose: "booking_amount" | "installment" | "token" | "refund" | "registration_fee";
  receiptNumber: string;
  /** Null for a token or a refund, which belong to no booking (spec 0016). */
  bookingNumber: string | null;
  issuedAt: Date;
  amountPaise: bigint;
  /**
   * The booking's list price (spec 0010, AC-16); null for a booking from before #11, which kept only its total, and
   * with the discount and total, null for a token or a refund.
   */
  listPricePaise: bigint | null;
  discountPaise: bigint | null;
  totalPaise: bigint | null;
  buyer: { name: string; mobile: string };
  /** Null for a registration fee, which belongs to no plot (spec 0018). */
  plot: { number: string; widthFt: number | null; depthFt: number | null; areaSqft: number } | null;
  /** The staff member who took the cash; null only if their account no longer exists. */
  receivedBy: string | null;
  /**
   * The site profile's address parts (spec 0012, AC-4), which the layout prints as one line with the state's name,
   * and the number of its live RERA approval (AC-7); null until the admin adds one.
   */
  site: { name: string; address: SiteAddress; rera: string | null };
  /**
   * Spec 0011, AC-13: the rows the payment went to, paid to date, payable, balance, and next due, from the
   * payment's frozen summary only, so a reprint always matches. Null for receipts from before #12, and for a token or
   * a refund.
   */
  schedule: ReceiptSummary | null;
  /** Spec 0016, AC-4: a token's receipt prints how long it held the plot when it was taken, frozen with it. */
  token?: { holdUntil: Date };
  /** Spec 0016, AC-9: a refund's receipt names the token receipt it paid back. */
  refund?: { tokenReceiptNumber: string };
  /**
   * Spec 0018, AC-13: a registration fee prints its registration, the selections it bought at what fee each, and the
   * launch start, frozen with it, and the cash deadline for selected plots as the launch holds it now.
   */
  registrationFee?: {
    registrationNumber: string;
    selections: number;
    feePerSelectionPaise: bigint;
    launchStartsAt: Date;
    cashDeadlineAt: Date | null;
  };
};

/**
 * A booking amount, installment, or token payment's receipt, read through the call's scoped client (so the caller's
 * ownership rules apply). The staff name comes through the access helper for users, the one way
 * to read the global User model (spec 0004). A token and its refund have no booking: a token's plot comes from its
 * hold, a refund's from the hold of the token it paid back, and each block from its own frozen summary (spec 0016).
 */
export async function readReceipt(
  ctx: { db: Database; resolver: AccessResolver },
  paymentId: string,
  copy: ReceiptData["copy"],
): Promise<ReceiptData> {
  const payment = await ctx.db.payment.findUnique({
    where: { id: paymentId },
    select: {
      purpose: true,
      receiptSummary: true,
      receiptNumber: true,
      receivedAt: true,
      amountPaise: true,
      receivedBy: true,
      customer: { select: { name: true, mobile: true } },
      site: {
        select: {
          name: true,
          addressLine: true,
          addressLocality: true,
          addressTaluka: true,
          addressDistrict: true,
          addressState: true,
          addressPin: true,
          approvals: { where: { kind: "rera", deletedAt: null }, select: { number: true }, take: 1 },
        },
      },
      booking: {
        select: {
          number: true,
          listPricePaise: true,
          discountPaise: true,
          totalPaise: true,
          plot: { select: PLOT_FIELDS },
        },
      },
      hold: { select: { plot: { select: PLOT_FIELDS } } },
      refundOf: { select: { hold: { select: { plot: { select: PLOT_FIELDS } } } } },
      launchRegistration: { select: { number: true, launch: { select: { cashDeadlineAt: true } } } },
    },
  });
  if (!payment?.receiptNumber) throw notFound();
  const { site } = payment;
  // Booking amounts (#7), installments (#12), tokens and their refunds (#18), and launch registration fees (#20) print
  // here; nothing else has a receipt.
  let printed: Pick<
    ReceiptData,
    | "purpose"
    | "bookingNumber"
    | "listPricePaise"
    | "discountPaise"
    | "totalPaise"
    | "schedule"
    | "token"
    | "refund"
    | "registrationFee"
  > & { plot: NonNullable<typeof payment.booking>["plot"] | null };
  if (payment.purpose === "registration_fee" && payment.launchRegistration) {
    const summary = registrationFeeSummarySchema.parse(payment.receiptSummary);
    printed = {
      purpose: "registration_fee",
      bookingNumber: null,
      listPricePaise: null,
      discountPaise: null,
      totalPaise: null,
      schedule: null,
      registrationFee: {
        registrationNumber: payment.launchRegistration.number,
        selections: summary.selections,
        feePerSelectionPaise: BigInt(summary.feePerSelectionPaise),
        launchStartsAt: summary.launchStartsAt,
        cashDeadlineAt: payment.launchRegistration.launch.cashDeadlineAt,
      },
      plot: null,
    };
  } else if (payment.purpose === "token" && payment.hold) {
    printed = {
      purpose: "token",
      bookingNumber: null,
      listPricePaise: null,
      discountPaise: null,
      totalPaise: null,
      schedule: null,
      token: { holdUntil: tokenSummarySchema.parse(payment.receiptSummary).holdUntil },
      plot: payment.hold.plot,
    };
  } else if (payment.purpose === "refund" && payment.refundOf?.hold) {
    printed = {
      purpose: "refund",
      bookingNumber: null,
      listPricePaise: null,
      discountPaise: null,
      totalPaise: null,
      schedule: null,
      refund: { tokenReceiptNumber: refundSummarySchema.parse(payment.receiptSummary).tokenReceiptNumber },
      plot: payment.refundOf.hold.plot,
    };
  } else if ((payment.purpose === "booking_amount" || payment.purpose === "installment") && payment.booking) {
    printed = {
      purpose: payment.purpose,
      bookingNumber: payment.booking.number,
      listPricePaise: payment.booking.listPricePaise,
      discountPaise: payment.booking.discountPaise,
      totalPaise: payment.booking.totalPaise,
      schedule: payment.receiptSummary === null ? null : scheduleSummarySchema.parse(payment.receiptSummary),
      plot: payment.booking.plot,
    };
  } else {
    throw notFound();
  }
  const names = await userNames(ctx.resolver, [payment.receivedBy]);
  const { plot, ...rest } = printed;

  return {
    copy,
    ...rest,
    receiptNumber: payment.receiptNumber,
    issuedAt: payment.receivedAt,
    amountPaise: payment.amountPaise,
    buyer: { name: payment.customer.name, mobile: payment.customer.mobile },
    plot: plot && {
      number: plot.number,
      widthFt: sizeOf(plot.widthFt),
      depthFt: sizeOf(plot.depthFt),
      areaSqft: sizeOf(plot.areaSqft),
    },
    receivedBy: names.get(payment.receivedBy) ?? null,
    site: {
      name: site.name,
      address: {
        line: site.addressLine,
        locality: site.addressLocality,
        taluka: site.addressTaluka,
        district: site.addressDistrict,
        state: site.addressState,
        pin: site.addressPin,
      },
      rera: site.approvals[0]?.number ?? null,
    },
  };
}

/** `payments.receipt` (AC-11): any later view of a receipt, always a duplicate. `payment.view` rules apply. */
export async function receiptOf(ctx: BookingContext, input: { paymentId: string }): Promise<ReceiptData> {
  await findInScopeOrThrow(ctx, "payment", input.paymentId);
  return readReceipt(ctx, input.paymentId, "duplicate");
}

/**
 * `payments.logReprint` (AC-11, AC-13): staff or an admin printing a duplicate leaves a
 * `receipt.reprinted` event on the payment's history (spec 0006). Ids only.
 */
export async function logReprint(ctx: BookingContext, input: { paymentId: string }): Promise<{ ok: true }> {
  const payment = await findInScopeOrThrow(ctx, "payment", input.paymentId);
  await recordSiteEvent(ctx, { entityType: "payment", entityId: payment.id, action: "receipt.reprinted" });
  ctx.log?.set({ booking: { action: "payments.logReprint", paymentId: payment.id } });
  return { ok: true };
}
