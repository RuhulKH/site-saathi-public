import { z } from "zod";

import { lookupCustomerByMobile, MOBILE_PATTERN } from "../access/customers";
import { router, siteProcedure } from "../index";

export const customersRouter = router({
  /** A returning buyer's id and name for an exact mobile, or null (AC-11). */
  lookupByMobile: siteProcedure("customer.lookup_by_mobile")
    .input(z.object({ mobile: z.string().regex(MOBILE_PATTERN) }))
    .query(({ ctx, input }) => lookupCustomerByMobile(ctx.resolver, ctx.access, input.mobile)),
});
