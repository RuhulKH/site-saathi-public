import { router, siteProcedure } from "../../index";
import { recordConsent, recordWithdrawal } from "./consent";
import { consentMine, mine } from "./mine";
import { noticeOf } from "./notice";
import { removeCoApplicant, saveCoApplicant, saveNominees } from "./parties";
import { forBooking } from "./read";
import { saveMine, savePerson } from "./save";
import {
  consentMineInput,
  forBookingInput,
  recordConsentInput,
  recordWithdrawalInput,
  removeCoApplicantInput,
  saveCoApplicantInput,
  saveMineInput,
  saveNomineesInput,
  savePersonInput,
  verifyInput,
  viewLogInput,
} from "./schema";
import { verify } from "./verify";
import { viewLog } from "./views";

export const kycRouter = router({
  /** A booking's KYC for builder admins and site staff: masked numbers, slots, consent, co applicant, nominees (AC-1, AC-10). */
  forBooking: siteProcedure("customer.view_kyc")
    .input(forBookingInput)
    .query(({ ctx, input }) => forBooking(ctx, input)),
  /** Save a buyer's or co applicant's address, occupation, Aadhaar, and PAN or Form 60, encrypted (AC-1 to AC-4, AC-14). */
  savePerson: siteProcedure("customer.edit_kyc")
    .input(savePersonInput)
    .mutation(({ ctx, input }) => savePerson(ctx, input)),
  /** Who opened a person's KYC photos, newest first, for builder admins (AC-7). */
  viewLog: siteProcedure("customer.view_kyc_documents")
    .input(viewLogInput)
    .query(({ ctx, input }) => viewLog(ctx, input)),
  /** The consent notice's version, the builder's name, and its privacy contact (AC-8). */
  notice: siteProcedure("customer.view_kyc").query(({ ctx }) => noticeOf(ctx)),
  /** Staff record a person's consent at the counter (`staff_attested`, AC-8). */
  recordConsent: siteProcedure("customer.edit_kyc")
    .input(recordConsentInput)
    .mutation(({ ctx, input }) => recordConsent(ctx, input)),
  /** Staff record a consent withdrawal with the date it was received (AC-8, AC-11). */
  recordWithdrawal: siteProcedure("customer.edit_kyc")
    .input(recordWithdrawalInput)
    .mutation(({ ctx, input }) => recordWithdrawal(ctx, input)),
  /** Stamp a complete person's KYC verified after seeing the original cards (AC-11). */
  verify: siteProcedure("customer.verify_kyc")
    .input(verifyInput)
    .mutation(({ ctx, input }) => verify(ctx, input)),
  /** Add the booking's co applicant or change their details (AC-12, AC-14). */
  saveCoApplicant: siteProcedure("booking.edit_parties")
    .input(saveCoApplicantInput)
    .mutation(({ ctx, input }) => saveCoApplicant(ctx, input)),
  /** Remove the co applicant; their KYC record stays for #42 (AC-12). */
  removeCoApplicant: siteProcedure("booking.edit_parties")
    .input(removeCoApplicantInput)
    .mutation(({ ctx, input }) => removeCoApplicant(ctx, input)),
  /** Replace the booking's nominees, 0 to 4, with shares adding up to 100 (AC-13). */
  saveNominees: siteProcedure("booking.edit_parties")
    .input(saveNomineesInput)
    .mutation(({ ctx, input }) => saveNominees(ctx, input)),
  /** A customer's own masked KYC, status, and the consent notice (AC-15); #20 builds the form on it. */
  mine: siteProcedure("customer.view_kyc").query(({ ctx }) => mine(ctx)),
  /** A customer saves their own KYC on their own buyer record (AC-15). */
  saveMine: siteProcedure("customer.edit_kyc")
    .input(saveMineInput)
    .mutation(({ ctx, input }) => saveMine(ctx, input)),
  /** A customer gives their own consent, method `self` (AC-8, AC-15). */
  consentMine: siteProcedure("customer.edit_kyc")
    .input(consentMineInput)
    .mutation(({ ctx, input }) => consentMine(ctx, input)),
});
