import { authedProcedure, publicProcedure, router, siteProcedure } from "../../index";
import { cancelLaunch, getLaunch, publishLaunch, saveLaunch } from "./launch";
import { registerForm, registerOnline } from "./online";
import { publicPage } from "./public";
import {
  listRegistrations,
  mine,
  passOf,
  recordFee,
  registerBuyer,
  registrationDetail,
  reissuePass,
} from "./registrations";
import {
  cancelLaunchInput,
  launchSlugInput,
  listRegistrationsInput,
  publishLaunchInput,
  recordFeeInput,
  registerBuyerInput,
  registerOnlineInput,
  registrationInput,
  saveLaunchInput,
} from "./schema";

// Spec 0018: a site's launch (builder admins set it up, site staff read it), and its registrations (counter staff
// register buyers and take fees as `payment.record`).

export const launchesRouter = router({
  /** The public launch page's data, for anyone, limited per client address (AC-5, AC-18). */
  publicPage: publicProcedure.input(launchSlugInput).query(({ ctx, input }) => publicPage(ctx, input)),
  /** The register form for a signed in person: the launch, the prefill, and whether they may register (AC-7). */
  registerForm: authedProcedure.input(launchSlugInput).query(({ ctx, input }) => registerForm(ctx, input)),
  /** A signed in person registers online for the slug's launch (AC-7, AC-8). */
  register: authedProcedure.input(registerOnlineInput).mutation(({ ctx, input }) => registerOnline(ctx, input)),
  /** The site's live launch, or its latest ended one, with totals and the screen's clock (AC-1, AC-15). */
  get: siteProcedure("launch.view").query(({ ctx }) => getLaunch(ctx)),
  /** A new draft, or a change to a draft or published launch at the version read (AC-1, AC-3). */
  save: siteProcedure("launch.manage")
    .input(saveLaunchInput)
    .mutation(({ ctx, input }) => saveLaunch(ctx, input)),
  /** A complete draft goes public (AC-2). */
  publish: siteProcedure("launch.manage")
    .input(publishLaunchInput)
    .mutation(({ ctx, input }) => publishLaunch(ctx, input)),
  /** A draft or published launch is cancelled with a reason (AC-4). */
  cancel: siteProcedure("launch.manage")
    .input(cancelLaunchInput)
    .mutation(({ ctx, input }) => cancelLaunch(ctx, input)),
});

export const registrationsRouter = router({
  /** A customer's own registration, KYC basics, fees, and pass (AC-9). */
  mine: siteProcedure("registration.view").query(({ ctx }) => mine(ctx)),
  /** A launch's registrations, searchable, a page at a time, for staff and builder admins (AC-15). */
  list: siteProcedure("registration.view")
    .input(listRegistrationsInput)
    .query(({ ctx, input }) => listRegistrations(ctx, input)),
  /** A new pass code for a registration, so a leaked copy stops working (AC-14). */
  reissuePass: siteProcedure("registration.create")
    .input(registrationInput)
    .mutation(({ ctx, input }) => reissuePass(ctx, input)),
  /** One registration with its buyer, KYC basics, and fees, for staff and builder admins (AC-12). */
  detail: siteProcedure("registration.view")
    .input(registrationInput)
    .query(({ ctx, input }) => registrationDetail(ctx, input)),
  /** Staff register a walk in buyer at the counter (AC-10). */
  registerBuyer: siteProcedure("registration.create")
    .input(registerBuyerInput)
    .mutation(({ ctx, input }) => registerBuyer(ctx, input)),
  /** Staff take the registration fee in cash, with its receipt (AC-12). */
  recordFee: siteProcedure("payment.record")
    .input(recordFeeInput)
    .mutation(({ ctx, input }) => recordFee(ctx, input)),
  /** A registration's QR pass, for staff to print or for its own customer (AC-14). */
  pass: siteProcedure("registration.view")
    .input(registrationInput)
    .query(({ ctx, input }) => passOf(ctx, input)),
});
