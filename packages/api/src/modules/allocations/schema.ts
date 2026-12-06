// Input rules for broker allocation (spec 0015). No server dependencies: the web app imports this file too.
import { z } from "zod";

import { MAX_PLOTS_PER_SAVE } from "./rules";

/** One to 2000 plots of the site, each once (AC-1). */
const plotIdsInput = z
  .array(z.uuid())
  .min(1)
  .max(MAX_PLOTS_PER_SAVE)
  .refine((ids) => new Set(ids).size === ids.length, "Each plot appears once.");

/** A user id (Better Auth's text ids). */
const userId = z.string().min(1).max(100);

/** Allocate to broker (AC-1 to AC-3, AC-6): no `expiresAt` means no expiry, clearing an old one. */
export const allocateInput = z.object({
  plotIds: plotIdsInput,
  brokerId: userId,
  exclusive: z.boolean(),
  expiresAt: z.date().optional(),
});

export type AllocateInput = z.infer<typeof allocateInput>;

/** Remove from broker (AC-4): one broker, or every broker when null. */
export const removeInput = z.object({ plotIds: plotIdsInput, brokerId: userId.nullable() });

export type RemoveInput = z.infer<typeof removeInput>;
