// Input rules for reserved plot requests (spec 0014). No server dependencies: the web app imports this file too.
import { z } from "zod";

import { buyerInput, optionalText } from "../bookings/schema";
import { REJECT_REASON_MIN_LENGTH, REQUEST_NOTE_MAX_LENGTH, REQUEST_VIEWS, REQUESTS_PAGE_SIZE } from "./rules";

/** The Walk in buyer fields a request takes: the mobile finds or creates the buyer, the name is used only for a new one. */
export const requestBuyerInput = buyerInput.pick({ mobile: true, name: true });

export type RequestBuyerInput = z.infer<typeof requestBuyerInput>;

export const createRequestInput = z.object({
  plotId: z.uuid(),
  /** Staff and brokers name the buyer; a customer sends for their own buyer row and names none (AC-6). */
  buyer: requestBuyerInput.optional(),
  note: optionalText(REQUEST_NOTE_MAX_LENGTH),
});

export type CreateRequestInput = z.infer<typeof createRequestInput>;

export const withdrawRequestInput = z.object({ requestId: z.uuid() });

/** Approve takes an optional note; Reject needs a reason of 5 to 500 characters (AC-12). */
export const decideRequestInput = z
  .object({
    requestId: z.uuid(),
    decision: z.enum(["approve", "reject"]),
    note: optionalText(REQUEST_NOTE_MAX_LENGTH),
  })
  .refine((input) => input.decision !== "reject" || (input.note?.length ?? 0) >= REJECT_REASON_MIN_LENGTH, {
    path: ["note"],
    message: "A rejection needs a reason of at least 5 characters.",
  });

export type DecideRequestInput = z.infer<typeof decideRequestInput>;

export const listRequestsInput = z.object({
  view: z.enum(REQUEST_VIEWS),
  /** The plot panel's requests on one plot. */
  plotId: z.uuid().optional(),
  /** Only the requests the caller sent (the plot panel for staff and brokers). */
  sentByMe: z.boolean().optional(),
  /** The last row's ordering pair from the previous page: `created_at` for Open, `decided_at` for Decided. */
  cursor: z.object({ at: z.date(), id: z.uuid() }).optional(),
  limit: z.number().int().min(1).max(REQUESTS_PAGE_SIZE).default(REQUESTS_PAGE_SIZE),
});

export type ListRequestsInput = z.infer<typeof listRequestsInput>;
