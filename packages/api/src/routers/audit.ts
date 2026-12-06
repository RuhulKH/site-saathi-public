import { z } from "zod";

import { HISTORY_ENTITY_TYPES } from "../audit/entity-types";
import { HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT, readHistory } from "../audit/history";
import { router, siteProcedure } from "../index";

/** The largest seq Postgres can hold (`bigint`); a larger cursor fails the query instead of matching. */
const MAX_SEQ = "9223372036854775807";

export const auditRouter = router({
  /** The full history of one plot, booking, or payment on the site, newest first (spec 0006, AC-9). */
  history: siteProcedure("audit.view")
    .input(
      z.object({
        entityType: z.enum(HISTORY_ENTITY_TYPES),
        entityId: z.uuid(),
        /** The last entry's seq from the previous page. Compared as text, so a bad value never reaches BigInt. */
        cursor: z
          .string()
          .regex(/^\d{1,19}$/)
          .refine((value) => value.padStart(MAX_SEQ.length, "0") <= MAX_SEQ)
          .optional(),
        limit: z.number().int().min(1).max(HISTORY_MAX_LIMIT).default(HISTORY_DEFAULT_LIMIT),
      }),
    )
    .query(({ ctx, input }) => readHistory(ctx, input)),
});
