import { router, siteProcedure } from "../../index";
import { listDues } from "./dues";
import { archiveStage, createStage, markStageReached, undoStage, updateStage } from "./milestones";
import { createPlan, plansForCounter, plansOverview, setPlanArchived, updatePlan } from "./plans";
import {
  archivePlanInput,
  createPlanInput,
  createStageInput,
  duesInput,
  markReachedInput,
  planOverviewInput,
  stageInput,
  undoStageInput,
  updatePlanInput,
  updateStageInput,
} from "./schema";

// Expected business results come back as a typed `outcome` union, never as an error (spec 0011).
// `bookings.detail`, `bookings.search`, and `payments.collect` sit on the bookings and payments routers beside
// their siblings.

export const duesRouter = router({
  /** The Dues page: unpaid rows of active bookings under one filter, with totals (AC-14, AC-15). */
  list: siteProcedure("dues.view")
    .input(duesInput)
    .query(({ ctx, input }) => listDues(ctx, input)),
});

export const paymentPlansRouter = router({
  /** The Payment plans page: plans, stages, and today, for builder admins and accountants (AC-1, AC-2). */
  overview: siteProcedure("price_list.view")
    .input(planOverviewInput)
    .query(({ ctx, input }) => plansOverview(ctx, input)),
  /** A builder admin adds a plan of one of the four types (AC-1). */
  create: siteProcedure("site.set_prices")
    .input(createPlanInput)
    .mutation(({ ctx, input }) => createPlan(ctx, input)),
  /** Saves a plan on the version the editor loaded (AC-1). */
  update: siteProcedure("site.set_prices")
    .input(updatePlanInput)
    .mutation(({ ctx, input }) => updatePlan(ctx, input)),
  /** Archives or restores a plan (AC-1). */
  setArchived: siteProcedure("site.set_prices")
    .input(archivePlanInput)
    .mutation(({ ctx, input }) => setPlanArchived(ctx, input)),
  /** The site's live plans, its stages, and today, for the counter's Plan picker and preview (AC-4). */
  forCounter: siteProcedure("booking.create").query(({ ctx }) => plansForCounter(ctx)),
});

export const milestonesRouter = router({
  /** A builder admin adds a stage, last (AC-2). */
  create: siteProcedure("site.set_prices")
    .input(createStageInput)
    .mutation(({ ctx, input }) => createStage(ctx, input)),
  /** Renames a stage or moves it up or down (AC-2). */
  update: siteProcedure("site.set_prices")
    .input(updateStageInput)
    .mutation(({ ctx, input }) => updateStage(ctx, input)),
  /** Archives a stage nothing uses (AC-2). */
  archive: siteProcedure("site.set_prices")
    .input(stageInput)
    .mutation(({ ctx, input }) => archiveStage(ctx, input.milestoneId)),
  /** Marks a stage reached, or corrects its date with a reason, and dates its installments (AC-2). */
  markReached: siteProcedure("site.set_prices")
    .input(markReachedInput)
    .mutation(({ ctx, input }) => markStageReached(ctx, input)),
  /** Sets a reached stage back to pending, with a reason, and undates its installments (AC-2). */
  undo: siteProcedure("site.set_prices")
    .input(undoStageInput)
    .mutation(({ ctx, input }) => undoStage(ctx, input)),
});
