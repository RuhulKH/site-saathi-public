import { describeAccess } from "../access/me";
import { authedProcedure, router } from "../index";

export const accessRouter = router({
  /** Who the caller is and what they may do on each of their sites (AC-19). */
  me: authedProcedure.query(({ ctx }) => describeAccess(ctx.resolver, ctx.session)),
});
