import { softDelete, type Transaction } from "@site-saathi/db";
import { TRPCError } from "@trpc/server";

import { findInScopeOrThrow } from "../../access/find";
import { commitOnlySuccess } from "../bookings/transaction";
import { calendarDateOf, dateColumnOf } from "../payments/dates";
import { todayOf } from "../payments/ledger";
import { createDataKey } from "./keys";
import type { KycNominee } from "./read";
import { liveCoApplicant, logKyc, requireAllMode, type KycContext } from "./records";
import { isMinorOn, nomineeProblem } from "./rules";
import type { RemoveCoApplicantInput, SaveCoApplicantInput, SaveNomineesInput } from "./schema";

export type SaveCoApplicantResult =
  { outcome: "saved"; coApplicantId: string; recordId: string; partiesVersion: number } | { outcome: "stale" };

export type RemoveCoApplicantResult =
  { outcome: "removed"; partiesVersion: number } | { outcome: "stale" | "no_co_applicant" };

export type SaveNomineesResult =
  | { outcome: "saved"; nominees: KycNominee[]; partiesVersion: number }
  | { outcome: "stale" | "shares_not_100" }
  | { outcome: "guardian_required"; index: number };

/**
 * The one conditional update every co applicant and nominee change starts with (AC-14): bumps the booking's
 * `parties_version` only at the version the caller read. Null means stale, and nothing is written.
 */
async function bumpParties(tx: Transaction, ctx: Pick<KycContext, "access">, bookingId: string, expected: number) {
  const { tenantId, siteId } = ctx.access;
  const [row] = await tx.$queryRaw<{ partiesVersion: number }[]>`
    UPDATE booking SET parties_version = parties_version + 1, updated_at = now()
    WHERE tenant_id = ${tenantId}::uuid AND site_id = ${siteId}::uuid AND id = ${bookingId}::uuid
      AND parties_version = ${expected}
    RETURNING parties_version AS "partiesVersion"`;
  return row?.partiesVersion ?? null;
}

/**
 * `kyc.saveCoApplicant` (AC-12, AC-14): adds the booking's one co applicant, with a new `co_applicant` KYC record and
 * its own data key, or changes the live one's name, mobile, email, address, and relation. Their KYC is saved like the
 * buyer's, through `kyc.savePerson` with `person: "co_applicant"`.
 */
export async function saveCoApplicant(ctx: KycContext, input: SaveCoApplicantInput): Promise<SaveCoApplicantResult> {
  requireAllMode(ctx.access);
  const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const { tenantId } = ctx.access;
  const details = {
    name: input.name,
    mobile: input.mobile,
    email: input.email ?? null,
    address: input.address ?? null,
    relation: input.relation,
  };
  const { result } = await commitOnlySuccess<SaveCoApplicantResult>(ctx.db, async (tx, rollback) => {
    const partiesVersion = await bumpParties(tx, ctx, booking.id, input.expectedPartiesVersion);
    if (partiesVersion === null) return rollback({ outcome: "stale" });
    const live = await liveCoApplicant(tx, ctx.access, booking.id);
    if (live) {
      await tx.bookingCoApplicant.update({ where: { id: live.coApplicantId }, data: details });
      return {
        result: { outcome: "saved", coApplicantId: live.coApplicantId, recordId: live.record.id, partiesVersion },
        changed: [],
      };
    }
    const [record] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO kyc_record (tenant_id, kind) VALUES (${tenantId}::uuid, 'co_applicant') RETURNING id::text AS id`;
    if (!record) throw new Error("kyc_record insert returned no row");
    await createDataKey(tx, ctx.kyc.keyring, tenantId, record.id);
    const row = await tx.bookingCoApplicant.create({
      data: { tenantId, siteId: ctx.access.siteId, bookingId: booking.id, kycRecordId: record.id, ...details },
      select: { id: true },
    });
    return {
      result: { outcome: "saved", coApplicantId: row.id, recordId: record.id, partiesVersion },
      changed: [],
    };
  });
  logKyc(ctx, {
    action: "kyc.saveCoApplicant",
    outcome: result.outcome,
    bookingId: booking.id,
    recordId: result.outcome === "saved" ? result.recordId : undefined,
  });
  return result;
}

/**
 * `kyc.removeCoApplicant` (AC-12): soft deletes the live co applicant's row only. Their KYC record stays, out of reach
 * on screen behind the site KYC filter, for #42 to decide; a later co applicant gets a new row and record.
 */
export async function removeCoApplicant(
  ctx: KycContext,
  input: RemoveCoApplicantInput,
): Promise<RemoveCoApplicantResult> {
  requireAllMode(ctx.access);
  const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const { tenantId, userId } = ctx.access;
  const { result } = await commitOnlySuccess<RemoveCoApplicantResult>(ctx.db, async (tx, rollback) => {
    const partiesVersion = await bumpParties(tx, ctx, booking.id, input.expectedPartiesVersion);
    if (partiesVersion === null) return rollback({ outcome: "stale" });
    const live = await liveCoApplicant(tx, ctx.access, booking.id);
    if (!live) return rollback({ outcome: "no_co_applicant" });
    await softDelete(tx, "bookingCoApplicant", live.coApplicantId, { tenantId, by: userId });
    return { result: { outcome: "removed", partiesVersion }, changed: [] };
  });
  logKyc(ctx, { action: "kyc.removeCoApplicant", outcome: result.outcome, bookingId: booking.id });
  return result;
}

/**
 * `kyc.saveNominees` (AC-13, AC-14): replaces the booking's nominee list in one save, in display order. Kept ids are
 * updated, new ones inserted, and missing ones soft deleted. A date of birth after today is refused, a nominee under
 * 18 on the day it is saved (India time, from the Postgres clock) needs a guardian, and the shares must add up to
 * 100; `booking_nominee_totals` checks the result again at commit, so swapping rows in any order is safe.
 */
export async function saveNominees(ctx: KycContext, input: SaveNomineesInput): Promise<SaveNomineesResult> {
  requireAllMode(ctx.access);
  const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const { tenantId, userId } = ctx.access;
  const { result } = await commitOnlySuccess<SaveNomineesResult>(ctx.db, async (tx, rollback) => {
    const partiesVersion = await bumpParties(tx, ctx, booking.id, input.expectedPartiesVersion);
    if (partiesVersion === null) return rollback({ outcome: "stale" });
    const today = await todayOf(tx);
    const problem = nomineeProblem(input.nominees, today);
    if (problem?.kind === "future_birth") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "A nominee's date of birth cannot be after today." });
    }
    if (problem?.kind === "guardian_required") return rollback({ outcome: "guardian_required", index: problem.index });
    if (problem?.kind === "shares_not_100") return rollback({ outcome: "shares_not_100" });

    const existing = await tx.bookingNominee.findMany({ where: { bookingId: booking.id }, select: { id: true } });
    const live = new Set(existing.map((row) => row.id));
    if (input.nominees.some((nominee) => nominee.id !== undefined && !live.has(nominee.id))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "A nominee id is not one of this booking's nominees." });
    }
    const kept = new Set(input.nominees.flatMap((nominee) => (nominee.id ? [nominee.id] : [])));
    for (const id of live) {
      if (!kept.has(id)) await softDelete(tx, "bookingNominee", id, { tenantId, by: userId });
    }
    for (const [index, nominee] of input.nominees.entries()) {
      const data = {
        position: index + 1,
        name: nominee.name,
        relation: nominee.relation,
        dateOfBirth: dateColumnOf(nominee.dateOfBirth),
        sharePercent: nominee.sharePercent,
        // A guardian only for someone under 18 on the day of the save.
        guardianName: isMinorOn(nominee.dateOfBirth, today) ? (nominee.guardianName ?? null) : null,
        mobile: nominee.mobile ?? null,
        address: nominee.address ?? null,
      };
      if (nominee.id) await tx.bookingNominee.update({ where: { id: nominee.id }, data });
      else {
        await tx.bookingNominee.create({
          data: { tenantId, siteId: ctx.access.siteId, bookingId: booking.id, ...data },
        });
      }
    }
    const saved = await tx.bookingNominee.findMany({
      where: { bookingId: booking.id },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    return {
      result: {
        outcome: "saved",
        partiesVersion,
        nominees: saved.map((row) => ({
          id: row.id,
          position: row.position,
          name: row.name,
          relation: row.relation,
          dateOfBirth: calendarDateOf(row.dateOfBirth),
          sharePercent: row.sharePercent,
          guardianName: row.guardianName,
          mobile: row.mobile,
          address: row.address,
        })),
      },
      changed: [],
    };
  });
  logKyc(ctx, { action: "kyc.saveNominees", outcome: result.outcome, bookingId: booking.id });
  return result;
}
