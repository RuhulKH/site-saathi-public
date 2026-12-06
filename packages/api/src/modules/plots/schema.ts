// Input rules for setting plots aside (spec 0014). No server dependencies: the web app imports this file too.
import { z } from "zod";

import { optionalText } from "../bookings/schema";
import { RESERVED_REASONS, SET_ASIDE_MAX_PLOTS, SET_ASIDE_NOTE_MAX_LENGTH } from "./set-aside-rules";

/** One to 2000 plots of the site, each once (AC-3). */
const plotIdsInput = z
  .array(z.uuid())
  .min(1)
  .max(SET_ASIDE_MAX_PLOTS)
  .refine((ids) => new Set(ids).size === ids.length, "Each plot appears once.");

const note = optionalText(SET_ASIDE_NOTE_MAX_LENGTH);

/** Reserved with a reason, Owner share for one of the site's owners, Not for sale, or back to Available (AC-1, AC-2). */
export const setAsideTargetInput = z.discriminatedUnion("status", [
  z.object({ status: z.literal("reserved"), reason: z.enum(RESERVED_REASONS), note }),
  z.object({ status: z.literal("owner_share"), siteOwnerId: z.uuid(), note }),
  z.object({ status: z.literal("not_for_sale"), note }),
  z.object({ status: z.literal("available") }),
]);

/** A target as a form sends it, before the note is trimmed. */
export type SetAsideTargetInput = z.input<typeof setAsideTargetInput>;

export const setAsideInput = z
  .object({ plotIds: plotIdsInput, target: setAsideTargetInput })
  .refine(({ target }) => target.status !== "reserved" || target.reason !== "other" || target.note !== undefined, {
    path: ["target", "note"],
    message: "A note is required when the reason is Other.",
  });

export type SetAsideInput = z.infer<typeof setAsideInput>;

export const setAsideDetailsInput = z.object({ plotIds: plotIdsInput });
