import type { Transaction } from "@site-saathi/db";
import { TRPCError } from "@trpc/server";

import { commitOnlySuccess } from "../bookings/transaction";
import { dateColumnOf } from "../payments/dates";
import { todayOf } from "../payments/ledger";
import { uniqueIndexOf } from "../payments/plans";
import { KYC_NOTICE_VERSION, privacyContactOf } from "./notice";
import { personOfBooking, personOfCustomer, type PersonKyc } from "./read";
import {
  buyerRecordOf,
  ensureBuyerRecord,
  liveCoApplicant,
  logKyc,
  requireAllMode,
  subjectLogIds,
  subjectOf,
  type KycContext,
  type KycSubject,
  type RecordState,
} from "./records";
import type { KycPerson } from "./rules";
import type { RecordConsentInput, RecordWithdrawalInput } from "./schema";

export type RecordConsentResult =
  | { outcome: "consent_recorded"; kyc: PersonKyc }
  | { outcome: "already_consented" | "privacy_contact_missing" | "notice_outdated" | "no_co_applicant" };

export type RecordWithdrawalResult =
  { outcome: "withdrawal_recorded"; kyc: PersonKyc } | { outcome: "no_active_consent" | "no_co_applicant" };

type ConsentMethod = "staff_attested" | "self";

/** Bumps a person's version after a consent or a withdrawal (AC-14); a withdrawal also clears the stamp (AC-11). */
async function bumpRecord(tx: Transaction, tenantId: string, recordId: string, clearStamp: boolean) {
  await tx.$executeRaw`
    UPDATE kyc_record SET version = version + 1, updated_at = now(),
      verified_at = CASE WHEN ${clearStamp}::boolean THEN NULL ELSE verified_at END,
      verified_by = CASE WHEN ${clearStamp}::boolean THEN NULL ELSE verified_by END
    WHERE tenant_id = ${tenantId}::uuid AND id = ${recordId}::uuid`;
}

/**
 * Records one consent for a person (AC-8, AC-14), in the caller's audited transaction: refused while the builder has no
 * privacy contact, then inserted with the notice version, the method, and who captured it, and the person's version
 * bumped. A second active consent breaks `kyc_consent_active_key`, mapped to `already_consented` after the rollback.
 */
export async function insertConsent(
  tx: Transaction,
  input: { tenantId: string; recordId: string; method: ConsentMethod; capturedBy: string },
): Promise<"inserted" | "privacy_contact_missing"> {
  const tenant = await tx.tenant.findFirstOrThrow({
    select: { privacyContactName: true, privacyContactMobile: true, privacyContactEmail: true },
  });
  if (!privacyContactOf(tenant)) return "privacy_contact_missing";
  await tx.$executeRaw`
    INSERT INTO kyc_consent (tenant_id, kyc_record_id, notice_version, method, captured_by)
    VALUES (${input.tenantId}::uuid, ${input.recordId}::uuid, ${KYC_NOTICE_VERSION}, ${input.method}::"ConsentMethod",
      ${input.capturedBy})`;
  await bumpRecord(tx, input.tenantId, input.recordId, false);
  return "inserted";
}

/** True for the unique violation of a second active consent. */
export function isAlreadyConsented(error: unknown) {
  return uniqueIndexOf(error) === "kyc_consent_active_key";
}

/**
 * `kyc.recordConsent` (AC-8, AC-14): staff tick that the person read the notice and agrees (`staff_attested`). Creates
 * the buyer's record when they have none, so consent can be the first thing recorded. A notice version other than the
 * current one answers `notice_outdated`.
 */
export async function recordConsent(ctx: KycContext, input: RecordConsentInput): Promise<RecordConsentResult> {
  requireAllMode(ctx.access);
  const subject = await subjectOf(ctx, input);
  const log = (outcome: string, recordId?: string) =>
    logKyc(ctx, { action: "kyc.recordConsent", outcome, ...subjectLogIds(subject), person: input.person, recordId });
  if (input.noticeVersion !== KYC_NOTICE_VERSION) {
    log("notice_outdated");
    return { outcome: "notice_outdated" };
  }
  let recordId: string | undefined;
  type Committed = { outcome: "consent_recorded" } | Exclude<RecordConsentResult, { kyc: PersonKyc }>;
  let committed: Committed;
  try {
    ({ result: committed } = await commitOnlySuccess<Committed>(ctx.db, async (tx, rollback) => {
      const record = await personRecord(tx, ctx, subject, input.person, { create: true });
      if (!record) return rollback({ outcome: "no_co_applicant" });
      recordId = record.id;
      const inserted = await insertConsent(tx, {
        tenantId: ctx.access.tenantId,
        recordId: record.id,
        method: "staff_attested",
        capturedBy: ctx.access.userId,
      });
      if (inserted !== "inserted") return rollback({ outcome: inserted });
      return { result: { outcome: "consent_recorded" }, changed: [] };
    }));
  } catch (error) {
    if (!isAlreadyConsented(error)) throw error;
    committed = { outcome: "already_consented" };
  }
  log(committed.outcome, recordId);
  if (committed.outcome !== "consent_recorded") return committed;
  return { outcome: "consent_recorded", kyc: await savedPerson(ctx, subject, input.person) };
}

/**
 * `kyc.recordWithdrawal` (AC-8, AC-11): staff record that a person withdrew their consent, with the India date it was
 * received (not after today, from the Postgres clock). Only the withdrawal fields of the active consent change, once;
 * the data stays, and the person's version is bumped and their verified stamp cleared in the same transaction.
 */
export async function recordWithdrawal(ctx: KycContext, input: RecordWithdrawalInput): Promise<RecordWithdrawalResult> {
  requireAllMode(ctx.access);
  const subject = await subjectOf(ctx, input);
  const { tenantId, userId } = ctx.access;
  let recordId: string | undefined;
  type Committed = { outcome: "withdrawal_recorded" } | Exclude<RecordWithdrawalResult, { kyc: PersonKyc }>;
  const { result } = await commitOnlySuccess<Committed>(ctx.db, async (tx, rollback) => {
    if (input.receivedOn > (await todayOf(tx))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "A withdrawal cannot be received after today." });
    }
    const record = await personRecord(tx, ctx, subject, input.person, { create: false });
    if (record === null)
      return rollback({ outcome: input.person === "buyer" ? "no_active_consent" : "no_co_applicant" });
    recordId = record.id;
    const [withdrawn] = await tx.$queryRaw<{ id: string }[]>`
      UPDATE kyc_consent
      SET withdrawn_at = now(), withdrawal_received_on = ${dateColumnOf(input.receivedOn)}::date,
        withdrawn_by = ${userId}, updated_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND kyc_record_id = ${record.id}::uuid AND withdrawn_at IS NULL
      RETURNING id::text AS id`;
    if (!withdrawn) return rollback({ outcome: "no_active_consent" });
    await bumpRecord(tx, tenantId, record.id, true);
    return { result: { outcome: "withdrawal_recorded" }, changed: [] };
  });
  logKyc(ctx, {
    action: "kyc.recordWithdrawal",
    outcome: result.outcome,
    ...subjectLogIds(subject),
    person: input.person,
    recordId,
  });
  if (result.outcome !== "withdrawal_recorded") return result;
  return { outcome: "withdrawal_recorded", kyc: await savedPerson(ctx, subject, input.person) };
}

/**
 * The record of one person on a booking or a launch registration (spec 0018, AC-11): the buyer's (created with its
 * key when `create` is set), or a booking's live co applicant's. Null when there is no such person (no co applicant,
 * or a buyer with no KYC and `create` off).
 */
export async function personRecord(
  tx: Transaction,
  ctx: Pick<KycContext, "access" | "kyc">,
  subject: KycSubject,
  person: KycPerson,
  { create }: { create: boolean },
): Promise<RecordState | null> {
  if (person === "co_applicant") {
    if (subject.kind !== "booking") return null;
    return (await liveCoApplicant(tx, ctx.access, subject.bookingId))?.record ?? null;
  }
  if (create) return (await ensureBuyerRecord(tx, ctx, subject.customerId)).record;
  return buyerRecordOf(tx, ctx.access.tenantId, subject.customerId);
}

async function savedPerson(ctx: KycContext, subject: KycSubject, person: KycPerson) {
  const kyc =
    subject.kind === "booking"
      ? await personOfBooking(ctx, { id: subject.bookingId, customerId: subject.customerId }, person)
      : await personOfCustomer(ctx, subject.customerId);
  if (!kyc) throw new Error("the person is missing right after their KYC changed");
  return kyc;
}
