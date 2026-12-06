import { router, tenantProcedure } from "../../index";
import { privacyContact, setPrivacyContact, setPrivacyContactInput } from "./settings";

export const builderRouter = router({
  /** The builder's privacy contact, for Builder settings (spec 0017, AC-9). */
  privacyContact: tenantProcedure("tenant.edit_settings").query(({ ctx }) => privacyContact(ctx)),
  /** Saves the builder's privacy contact, which the KYC consent notice names (AC-8, AC-9). */
  setPrivacyContact: tenantProcedure("tenant.edit_settings")
    .input(setPrivacyContactInput)
    .mutation(({ ctx, input }) => setPrivacyContact(ctx, input)),
});
