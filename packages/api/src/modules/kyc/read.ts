import type { ConsentMethod, Database, Prisma, Relation } from "@site-saathi/db";

import { findInScopeOrThrow } from "../../access/find";
import { modeFor } from "../../access/policy";
import type { SiteAccess } from "../../access/resolver";
import { userNames } from "../../access/users";
import { calendarDateOf, type CalendarDate } from "../payments/dates";
import { logKyc, requireAllMode, type KycContext } from "./records";
import {
  bookingKycStatus,
  KYC_DOCUMENT_TYPES,
  maskAadhaar,
  maskPan,
  personKycStatus,
  type KycDocumentType,
  type KycStatus,
  type MissingItem,
} from "./rules";
import type { ForBookingInput } from "./schema";

/**
 * A photo slot: when it was filled, and the file id and type only for callers who may open it (AC-6), so the viewer
 * shows an image in a dialog and opens a PDF in a new tab.
 */
export type KycSlot = { fileId: string | null; mime: string | null; uploadedAt: Date };

/**
 * One person's KYC as every screen and API answer shows it (spec 0017, API surface): masked numbers only, never a full
 * number, a cipher, or a fingerprint (AC-1, AC-2). `recordId` and `version` are null for a buyer with no KYC yet, who
 * still shows the customer's address; the first save then sends `expectedVersion: null`.
 */
export type PersonKyc = {
  recordId: string | null;
  version: number | null;
  occupation: string | null;
  aadhaar: { masked: string } | null;
  pan: { masked: string } | null;
  noPanForm60: boolean;
  address: string | null;
  documents: Record<KycDocumentType, KycSlot | null>;
  consent: {
    noticeVersion: string;
    method: ConsentMethod;
    givenAt: Date;
    capturedBy: { id: string; name: string | null };
  } | null;
  lastWithdrawal: { receivedOn: CalendarDate; recordedAt: Date } | null;
  verified: { at: Date; by: { id: string; name: string | null } } | null;
  status: KycStatus;
  missing: MissingItem[];
};

export type KycCoApplicant = {
  id: string;
  name: string;
  mobile: string;
  email: string | null;
  address: string | null;
  relation: Relation;
  kyc: PersonKyc;
};

export type KycNominee = {
  id: string;
  position: number;
  name: string;
  relation: Relation;
  dateOfBirth: CalendarDate;
  sharePercent: number;
  guardianName: string | null;
  mobile: string | null;
  address: string | null;
};

/** `kyc.forBooking`: a booking's whole KYC section. */
export type BookingKyc = {
  status: KycStatus;
  buyer: PersonKyc;
  coApplicant: KycCoApplicant | null;
  nominees: KycNominee[];
  partiesVersion: number;
};

/** The record columns a screen may see: never `*_cipher` or `*_index` (AC-1, AC-2). */
export const RECORD_SELECT = {
  id: true,
  version: true,
  occupation: true,
  aadhaarLast4: true,
  panLast4: true,
  noPanForm60: true,
  verifiedAt: true,
  verifiedBy: true,
  documents: { select: { type: true, storedFileId: true, updatedAt: true, storedFile: { select: { mime: true } } } },
  consents: {
    select: {
      noticeVersion: true,
      method: true,
      givenAt: true,
      capturedBy: true,
      withdrawnAt: true,
      withdrawalReceivedOn: true,
    },
    orderBy: { givenAt: "desc" },
  },
} satisfies Prisma.KycRecordSelect;

export type RecordView = Prisma.KycRecordGetPayload<{ select: typeof RECORD_SELECT }>;

/** True when the caller may open KYC photos (AC-6): builder admins, the super admin, and the customer for their own. */
export function canOpenDocuments(access: SiteAccess) {
  return access.isSuperAdmin || modeFor(access.roles, "customer.view_kyc_documents").mode !== "none";
}

/** User ids a person's KYC names (the verifier, the consent's capturer), for one names lookup. */
export function namedUsersOf(record: RecordView | null) {
  if (!record) return [];
  const active = record.consents.find((consent) => consent.withdrawnAt === null);
  return [record.verifiedBy, active?.capturedBy].filter((id): id is string => id !== null && id !== undefined);
}

/** Builds a person's masked KYC from their record (or none yet) and their address, and computes the status (AC-10). */
export function personKycOf(
  record: RecordView | null,
  address: string | null,
  options: { openDocuments: boolean; names: ReadonlyMap<string, string> },
): PersonKyc {
  const documents = Object.fromEntries(KYC_DOCUMENT_TYPES.map((type) => [type, null])) as Record<
    KycDocumentType,
    KycSlot | null
  >;
  for (const document of record?.documents ?? []) {
    documents[document.type] = {
      fileId: options.openDocuments ? document.storedFileId : null,
      mime: options.openDocuments ? document.storedFile.mime : null,
      uploadedAt: document.updatedAt,
    };
  }
  const active = record?.consents.find((consent) => consent.withdrawnAt === null) ?? null;
  const withdrawn = record?.consents.filter((consent) => consent.withdrawnAt !== null) ?? [];
  const latestWithdrawal = withdrawn.toSorted((a, b) => b.withdrawnAt!.getTime() - a.withdrawnAt!.getTime())[0];
  const nameOf = (id: string) => ({ id, name: options.names.get(id) ?? null });
  const { status, missing } = personKycStatus({
    hasAddress: Boolean(address?.trim()),
    hasAadhaar: Boolean(record?.aadhaarLast4),
    hasPan: Boolean(record?.panLast4),
    noPanForm60: record?.noPanForm60 ?? false,
    documents: new Set(record?.documents.map((document) => document.type) ?? []),
    hasActiveConsent: active !== null,
    verified: Boolean(record?.verifiedAt),
  });
  return {
    recordId: record?.id ?? null,
    version: record?.version ?? null,
    occupation: record?.occupation ?? null,
    aadhaar: record?.aadhaarLast4 ? { masked: maskAadhaar(record.aadhaarLast4) } : null,
    pan: record?.panLast4 ? { masked: maskPan(record.panLast4) } : null,
    noPanForm60: record?.noPanForm60 ?? false,
    address,
    documents,
    consent: active
      ? {
          noticeVersion: active.noticeVersion,
          method: active.method,
          givenAt: active.givenAt,
          capturedBy: nameOf(active.capturedBy),
        }
      : null,
    lastWithdrawal:
      latestWithdrawal?.withdrawalReceivedOn && latestWithdrawal.withdrawnAt
        ? {
            receivedOn: calendarDateOf(latestWithdrawal.withdrawalReceivedOn),
            recordedAt: latestWithdrawal.withdrawnAt,
          }
        : null,
    verified: record?.verifiedAt && record.verifiedBy ? { at: record.verifiedAt, by: nameOf(record.verifiedBy) } : null,
    status,
    missing,
  };
}

/** The buyer's record and address of one booking, read through the call's scoped client (the site KYC filter). */
async function buyerParts(db: Database, customerId: string) {
  const [customer, record] = await Promise.all([
    db.customer.findFirst({ where: { id: customerId }, select: { address: true } }),
    db.kycRecord.findFirst({ where: { customerId, kind: "buyer" }, select: RECORD_SELECT }),
  ]);
  return { address: customer?.address ?? null, record };
}

/** A customer's own buyer KYC, read through the call's scoped client (the customer's own rules, AC-15). */
export async function personOfCustomer(
  ctx: Pick<KycContext, "db" | "access" | "resolver">,
  customerId: string,
): Promise<PersonKyc> {
  const { address, record } = await buyerParts(ctx.db, customerId);
  const names = await userNames(ctx.resolver, namedUsersOf(record));
  return personKycOf(record, address, { openDocuments: canOpenDocuments(ctx.access), names });
}

/** One person of a booking, read fresh after a save: the buyer, or the live co applicant. */
export async function personOfBooking(
  ctx: Pick<KycContext, "db" | "access" | "resolver">,
  booking: { id: string; customerId: string },
  person: "buyer" | "co_applicant",
): Promise<PersonKyc | null> {
  const openDocuments = canOpenDocuments(ctx.access);
  if (person === "buyer") {
    const { address, record } = await buyerParts(ctx.db, booking.customerId);
    const names = await userNames(ctx.resolver, namedUsersOf(record));
    return personKycOf(record, address, { openDocuments, names });
  }
  const coApplicant = await ctx.db.bookingCoApplicant.findFirst({
    where: { bookingId: booking.id },
    select: { address: true, kycRecord: { select: RECORD_SELECT } },
  });
  if (!coApplicant) return null;
  const names = await userNames(ctx.resolver, namedUsersOf(coApplicant.kycRecord));
  return personKycOf(coApplicant.kycRecord, coApplicant.address, { openDocuments, names });
}

/**
 * `kyc.forBooking` (AC-1, AC-10, AC-12, AC-13): a booking's KYC for builder admins and site staff, masked. The booking
 * is read in scope first; the buyer, the live co applicant, and the live nominees through the scoped client.
 */
export async function forBooking(ctx: KycContext, input: ForBookingInput): Promise<BookingKyc> {
  requireAllMode(ctx.access);
  const booking = await findInScopeOrThrow(ctx, "booking", input.bookingId);
  const [buyer, coApplicant, nominees] = await Promise.all([
    buyerParts(ctx.db, booking.customerId),
    ctx.db.bookingCoApplicant.findFirst({
      where: { bookingId: booking.id },
      select: {
        id: true,
        name: true,
        mobile: true,
        email: true,
        address: true,
        relation: true,
        kycRecord: { select: RECORD_SELECT },
      },
    }),
    ctx.db.bookingNominee.findMany({
      where: { bookingId: booking.id },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    }),
  ]);
  const names = await userNames(ctx.resolver, [
    ...namedUsersOf(buyer.record),
    ...namedUsersOf(coApplicant?.kycRecord ?? null),
  ]);
  const options = { openDocuments: canOpenDocuments(ctx.access), names };
  const buyerKyc = personKycOf(buyer.record, buyer.address, options);
  const coKyc = coApplicant ? personKycOf(coApplicant.kycRecord, coApplicant.address, options) : null;
  logKyc(ctx, { action: "kyc.forBooking", bookingId: booking.id, recordId: buyerKyc.recordId ?? undefined });
  return {
    status: bookingKycStatus(buyerKyc.status, coKyc ? coKyc.status : undefined),
    buyer: buyerKyc,
    coApplicant:
      coApplicant && coKyc
        ? {
            id: coApplicant.id,
            name: coApplicant.name,
            mobile: coApplicant.mobile,
            email: coApplicant.email,
            address: coApplicant.address,
            relation: coApplicant.relation,
            kyc: coKyc,
          }
        : null,
    nominees: nominees.map((nominee) => ({
      id: nominee.id,
      position: nominee.position,
      name: nominee.name,
      relation: nominee.relation,
      dateOfBirth: calendarDateOf(nominee.dateOfBirth),
      sharePercent: nominee.sharePercent,
      guardianName: nominee.guardianName,
      mobile: nominee.mobile,
      address: nominee.address,
    })),
    partiesVersion: booking.partiesVersion,
  };
}
