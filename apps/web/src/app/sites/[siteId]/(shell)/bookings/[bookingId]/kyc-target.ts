/**
 * Whose KYC the person sheet and the consent dialogs write (spec 0018, AC-11): a booking's buyer or co applicant, or
 * a launch registration's buyer. Its one id spreads straight into the KYC calls' input.
 */
export type KycTarget = { bookingId: string } | { registrationId: string };
