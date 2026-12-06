import { customerOfCaller } from "../../access/customers";
import { encryptField, fingerprint } from "../../lib/crypto";
import { commitOnlySuccess } from "../bookings/transaction";
import { uniqueIndexOf } from "../payments/plans";
import { deleteStoredFiles, removeDocument } from "./files";
import { loadDataKey, numberAad } from "./keys";
import { personOfBooking, personOfCustomer, type PersonKyc } from "./read";
import {
  buyerRecordOf,
  coApplicantsOfCustomer,
  duplicateBuyer,
  duplicateBuyerMobileLast4,
  duplicateFieldOf,
  ensureBuyerRecord,
  liveCoApplicant,
  logKyc,
  requireAllMode,
  requireOwnMode,
  subjectLogIds,
  subjectOf,
  updateRecord,
  type KycContext,
  type NumberField,
  type RecordState,
  type RecordWrite,
} from "./records";
import { lastFourOf } from "./rules";
import type { SaveMineInput, SavePersonInput } from "./schema";

/** A customer's KYC saves, consents, and uploads in an hour (AC-15); the upload route shares the same window. */
export const KYC_CUSTOMER_ACTIONS_PER_HOUR = 20;

/** `kyc.savePerson`'s answers (AC-1, AC-3, AC-14). Only `saved` commits; every other outcome writes nothing. */
export type SavePersonResult =
  | { outcome: "saved"; kyc: PersonKyc }
  | { outcome: "stale" }
  | { outcome: "duplicate_aadhaar" | "duplicate_pan"; mobileLast4: string | null; removed: boolean }
  | { outcome: "same_as_buyer"; field: NumberField }
  | { outcome: "no_co_applicant" };

/**
 * `kyc.saveMine`'s answers (AC-3, AC-15): as `savePerson`'s, but a duplicate names no other customer, and a customer is
 * refused once verified, over the hourly limit, or without a buyer record with this builder.
 */
export type SaveMineResult =
  | { outcome: "saved"; kyc: PersonKyc }
  | { outcome: "stale" | "duplicate_aadhaar" | "duplicate_pan" | "locked_verified" | "rate_limited" | "no_customer" }
  | { outcome: "same_as_buyer"; field: NumberField };

type Committed =
  | { outcome: "saved"; recordId: string }
  | Exclude<SavePersonResult, { outcome: "saved" }>
  | { outcome: "locked_verified" };

/** Whose record a save writes: a booking's buyer or live co applicant, or the caller's own buyer record. */
type SaveTarget =
  | { kind: "buyer"; customerId: string; bookingId: string | null; self: boolean }
  | { kind: "co_applicant"; customerId: string; bookingId: string };

/** The fields a person save carries; numbers are already normalized by the schema. */
type SaveFields = Omit<SavePersonInput, "siteId" | "bookingId" | "registrationId" | "person">;

const duplicateOutcome = (field: NumberField) => (field === "aadhaar" ? "duplicate_aadhaar" : "duplicate_pan");

/** Fingerprints of the numbers a save carries, computed before the transaction (pure). */
function fingerprintsOf(ctx: Pick<KycContext, "access" | "kyc">, input: SaveFields) {
  const { indexKey } = ctx.kyc;
  const { tenantId } = ctx.access;
  return {
    aadhaar: input.aadhaar === undefined ? null : fingerprint(indexKey, "aadhaar", tenantId, input.aadhaar),
    pan: input.pan && "number" in input.pan ? fingerprint(indexKey, "pan", tenantId, input.pan.number) : null,
  };
}

/**
 * The one person save behind `kyc.savePerson` and `kyc.saveMine` (AC-1 to AC-4, AC-11, AC-14, AC-15): resolves the
 * record (creating a buyer's), refuses a duplicate or the other person's number on the same booking, encrypts the
 * changed numbers under the person's data key, and writes them in one conditional update at the version the caller
 * read. The unique index stays the real duplicate guard; its violation is mapped after the rollback.
 */
async function saveRecord(
  ctx: KycContext,
  target: SaveTarget,
  input: SaveFields,
): Promise<{ committed: Committed; recordId: string | null }> {
  const { tenantId } = ctx.access;
  const indexes = fingerprintsOf(ctx, input);
  let recordId: string | null = null;
  const removedFiles: (string | null)[] = [];
  let committed: Committed;
  try {
    ({ result: committed } = await commitOnlySuccess<Committed>(ctx.db, async (tx, rollback) => {
      let record: RecordState;
      let dataKey: Buffer | null = null;
      /** The other party or parties this person may share no number with (AC-3). */
      let others: Pick<RecordState, "aadhaarIndex" | "panIndex">[];
      if (target.kind === "buyer") {
        const ensured = await ensureBuyerRecord(tx, ctx, target.customerId);
        if (input.expectedVersion === null && !ensured.created) return rollback({ outcome: "stale" });
        ({ record, dataKey } = ensured);
        if (target.self && record.verified) return rollback({ outcome: "locked_verified" });
        if (target.bookingId) {
          const coApplicant = await liveCoApplicant(tx, ctx.access, target.bookingId);
          others = coApplicant ? [coApplicant.record] : [];
        } else {
          others = await coApplicantsOfCustomer(tx, ctx.access, target.customerId);
        }
      } else {
        const coApplicant = await liveCoApplicant(tx, ctx.access, target.bookingId);
        if (!coApplicant) return rollback({ outcome: "no_co_applicant" });
        if (input.expectedVersion === null) return rollback({ outcome: "stale" });
        record = coApplicant.record;
        const buyer = await buyerRecordOf(tx, tenantId, target.customerId);
        others = buyer ? [buyer] : [];
      }
      recordId = record.id;

      for (const field of ["aadhaar", "pan"] as const) {
        const index = indexes[field];
        if (index === null) continue;
        // Only buyers are checked against each other; a co applicant may share nothing with their own buyer (AC-3).
        if (target.kind === "buyer") {
          const holder = await duplicateBuyer(tx, tenantId, field, index, record.id);
          if (holder) return rollback({ outcome: duplicateOutcome(field), ...holder });
        }
        if (others.some((other) => (field === "aadhaar" ? other.aadhaarIndex : other.panIndex) === index)) {
          return rollback({ outcome: "same_as_buyer", field });
        }
      }

      const key = dataKey ?? (await loadDataKey(tx, ctx.kyc.keyring, tenantId, record.id));
      const write: RecordWrite = { clearStamp: false };
      if (input.occupation !== undefined) write.occupation = input.occupation;
      if (input.aadhaar !== undefined && indexes.aadhaar !== record.aadhaarIndex) {
        write.aadhaar = {
          cipher: encryptField(key, input.aadhaar, numberAad(record.id, "aadhaar")),
          last4: lastFourOf(input.aadhaar),
          index: indexes.aadhaar!,
        };
        write.clearStamp = true;
      }
      if (input.pan !== undefined) {
        if ("number" in input.pan && indexes.pan !== record.panIndex) {
          write.pan = {
            cipher: encryptField(key, input.pan.number, numberAad(record.id, "pan")),
            last4: lastFourOf(input.pan.number),
            index: indexes.pan!,
          };
          write.clearStamp = true;
        } else if ("form60" in input.pan && !record.noPanForm60) {
          write.pan = { form60: true };
          write.clearStamp = true;
        }
      }

      const version = await updateRecord(tx, tenantId, record.id, input.expectedVersion ?? record.version, write);
      if (version === null) return rollback({ outcome: "stale" });
      // AC-4: choosing Form 60 drops the PAN photo, and entering a PAN drops the Form 60 photo, rows and files.
      if (write.pan && "form60" in write.pan) removedFiles.push(await removeDocument(tx, tenantId, record.id, "pan"));
      if (write.pan && "cipher" in write.pan && record.noPanForm60) {
        removedFiles.push(await removeDocument(tx, tenantId, record.id, "form60"));
      }
      if (target.kind === "buyer" && input.address !== undefined) {
        await tx.customer.update({ where: { id: target.customerId }, data: { address: input.address } });
      }
      return { result: { outcome: "saved", recordId: record.id }, changed: [] };
    }));
  } catch (error) {
    // The unique index is the real duplicate guard (AC-3): two saves racing each other never both succeed.
    const field = duplicateFieldOf(uniqueIndexOf(error));
    if (!field) throw error;
    const holder = await duplicateBuyerMobileLast4(ctx, field, indexes[field]!, recordId);
    committed = {
      outcome: duplicateOutcome(field),
      mobileLast4: holder?.mobileLast4 ?? null,
      removed: holder?.removed ?? false,
    };
  }
  if (committed.outcome === "saved") await deleteStoredFiles(ctx.fileStore, removedFiles);
  return { committed, recordId };
}

/**
 * `kyc.savePerson` (AC-1 to AC-4, AC-11, AC-14): builder admins and site staff save a buyer's or co applicant's
 * address (the buyer's edits the customer's), occupation, Aadhaar, and PAN or Form 60. Booking status never matters
 * (AC-10). Spec 0018, AC-11: a launch registration's buyer is saved the same way, checked against the live co
 * applicants of all their bookings on the site.
 */
export async function savePerson(ctx: KycContext, input: SavePersonInput): Promise<SavePersonResult> {
  requireAllMode(ctx.access);
  const subject = await subjectOf(ctx, input);
  const bookingId = subject.kind === "booking" ? subject.bookingId : null;
  const target: SaveTarget =
    input.person === "co_applicant" && bookingId
      ? { kind: "co_applicant", customerId: subject.customerId, bookingId }
      : { kind: "buyer", customerId: subject.customerId, bookingId, self: false };
  const { committed, recordId } = await saveRecord(ctx, target, input);
  logKyc(ctx, {
    action: "kyc.savePerson",
    outcome: committed.outcome,
    ...subjectLogIds(subject),
    person: input.person,
    recordId: recordId ?? undefined,
  });
  if (committed.outcome === "locked_verified") throw new Error("a staff save never meets the customer lock");
  if (committed.outcome !== "saved") return committed;
  const kyc =
    subject.kind === "booking"
      ? await personOfBooking(ctx, { id: subject.bookingId, customerId: subject.customerId }, input.person)
      : await personOfCustomer(ctx, subject.customerId);
  if (!kyc) throw new Error("the saved person is missing right after the save");
  return { outcome: "saved", kyc };
}

/**
 * `kyc.saveMine` (AC-3, AC-15): a signed in customer saves their own address, occupation, Aadhaar, and PAN or Form 60,
 * on their own buyer record only. Refused once their KYC is verified, past 20 KYC writes an hour, or without a buyer
 * record with this builder. A duplicate never names the other customer.
 */
export async function saveMine(ctx: KycContext, input: SaveMineInput): Promise<SaveMineResult> {
  requireOwnMode(ctx.access);
  const log = (outcome: string, recordId?: string) =>
    logKyc(ctx, { action: "kyc.saveMine", outcome, person: "buyer", recordId });
  if (!(await ctx.live.countKycAction(ctx.access.userId, KYC_CUSTOMER_ACTIONS_PER_HOUR))) {
    log("rate_limited");
    return { outcome: "rate_limited" };
  }
  const customer = await customerOfCaller(ctx.resolver, ctx.access);
  if (!customer) {
    log("no_customer");
    return { outcome: "no_customer" };
  }
  const target: SaveTarget = { kind: "buyer", customerId: customer.id, bookingId: null, self: true };
  const { committed, recordId } = await saveRecord(ctx, target, input);
  log(committed.outcome, recordId ?? undefined);
  switch (committed.outcome) {
    case "saved":
      return { outcome: "saved", kyc: await personOfCustomer(ctx, customer.id) };
    case "duplicate_aadhaar":
    case "duplicate_pan":
      return { outcome: committed.outcome };
    case "no_co_applicant":
      throw new Error("a customer's own save never targets a co applicant");
    default:
      return committed;
  }
}
