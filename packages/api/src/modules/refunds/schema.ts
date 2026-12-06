// Input rules for the Refunds due list and a token refund (spec 0016, AC-8, AC-9). The site procedure adds `siteId`.
// No server dependencies: the web app imports this file too.
import { z } from "zod";

import { LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT } from "../bookings/rules";

export const listDueInput = z.object({
  /** A buyer's name part, their mobile digits, or a plot number prefix, any case. */
  q: z.string().trim().max(120).optional(),
  /** The last row's pair from the previous page, newest ended first. */
  cursor: z.object({ endedAt: z.date(), id: z.uuid() }).optional(),
  limit: z.number().int().min(1).max(LIST_MAX_LIMIT).default(LIST_DEFAULT_LIMIT),
});

export type ListDueInput = z.infer<typeof listDueInput>;

export const recordRefundInput = z.object({
  tokenPaymentId: z.uuid(),
  /** Made once per Refund confirm and kept across retries, so a resend never pays back twice. */
  clientRef: z.uuid(),
});
