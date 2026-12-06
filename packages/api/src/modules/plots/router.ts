import { router, siteProcedure } from "../../index";
import { setAsideDetailsInput, setAsideInput } from "./schema";
import { listPlots, statusSnapshot } from "./service";
import { setAside, setAsideDetails } from "./set-aside";

export const plotsRouter = router({
  /** Every plot of the site for the status board and the plot panel (spec 0005, AC-17). */
  list: siteProcedure("map.view").query(({ ctx }) => listPlots(ctx)),
  /** Each plot's status and version, the catch up after a reconnect (spec 0001, AC-10). */
  statusSnapshot: siteProcedure("map.view").query(({ ctx }) => statusSnapshot(ctx)),
  /** A builder admin sets plots aside, changes them, or makes them Available, one or many (spec 0014, AC-1 to AC-4). */
  setAside: siteProcedure("plot.reserve")
    .input(setAsideInput)
    .mutation(({ ctx, input }) => setAside(ctx, input)),
  /** The reason, note, owner, and open request count of set aside plots, for the roles that may see them (AC-2, AC-5). */
  setAsideDetails: siteProcedure("plot.view_set_aside")
    .input(setAsideDetailsInput)
    .query(({ ctx, input }) => setAsideDetails(ctx, input)),
});
