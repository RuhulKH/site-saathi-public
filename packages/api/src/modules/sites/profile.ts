import type { Transaction } from "@site-saathi/db";

import { notFound } from "../../access/errors";
import { modeFor, type SiteAction } from "../../access/policy";
import type { SiteAccess } from "../../access/resolver";
import { userNames } from "../../access/users";
import { calendarDateOf, type CalendarDate } from "../payments/dates";
import { todayOf } from "../payments/ledger";
import {
  APPROVAL_KINDS,
  COORDINATE_PLACES,
  expiryOf,
  hundredthsOf,
  launchWarningsOf,
  type ApprovalKind,
  type Expiry,
  type LaunchMissing,
  type LaunchWarning,
  type SiteAddress,
  type SiteStatus,
} from "./rules";
import { HOLD_RULES_SELECT, holdRulesOf, type HoldRules } from "./hold-rules";
import { launchMissingOf, plotCountsOf, type SitesContext } from "./status";

type Scope = Pick<SiteAccess, "tenantId" | "siteId">;

/** Decimals travel as strings (spec 0012, API surface), fixed to their column's places. */
export type DecimalLike = { toFixed(digits: number): string };

export type ProfileApproval = {
  id: string;
  kind: ApprovalKind;
  label: string | null;
  number: string;
  issuedOn: CalendarDate | null;
  expiresOn: CalendarDate | null;
  expiry: Expiry | null;
};

export type ProfileOwner = { id: string; userId: string; name: string; sharePct: string; canApproveReserved: boolean };

/** What only a builder admin reads (`site.edit`): what may still change, who may be an owner, and the launch check. */
export type ProfileAdmin = {
  /** The site has a booking or payment, so its code prints on them (spec 0005, `site_code_frozen`). */
  codeFrozen: boolean;
  /** The site has left Draft (`site_slug_frozen`). */
  slugFrozen: boolean;
  ownerCandidates: { userId: string; name: string }[];
  missing: LaunchMissing[];
  warnings: LaunchWarning[];
  plots: { available: number; held: number };
};

/** The site's facts and status as every site role reads them (AC-1). */
export type ProfileSite = {
  name: string;
  code: string;
  slug: string;
  status: SiteStatus;
  statusChangedAt: Date;
  address: SiteAddress;
  location: { lat: string; lng: string } | null;
  totalAreaSqft: string | null;
  surveyNumbers: string[];
};

/** `sites.profile` (AC-1, AC-18). `owners` and `admin` are left out entirely for callers without the action. */
export type SiteProfile = {
  site: ProfileSite;
  /** Spec 0016, AC-11: the hold lengths, the token, and the broker cap, for every role that opens the profile. */
  holdRules: HoldRules;
  approvals: ProfileApproval[];
  owners?: ProfileOwner[];
  admin?: ProfileAdmin;
  /** The calendar date in Asia/Kolkata from the Postgres clock, which the expiry words count from (AC-8). */
  today: CalendarDate;
};

/** Whether the caller holds the action on this site in full (a super admin always does). */
function holds(access: SiteAccess, action: SiteAction): boolean {
  return access.isSuperAdmin || modeFor(access.roles, action).mode === "all";
}

/** The site columns the profile reads, and the card saves compare and answer with. */
export const PROFILE_SITE_SELECT = {
  name: true,
  code: true,
  slug: true,
  status: true,
  statusChangedAt: true,
  addressLine: true,
  addressLocality: true,
  addressTaluka: true,
  addressDistrict: true,
  addressState: true,
  addressPin: true,
  lat: true,
  lng: true,
  totalAreaSqft: true,
  surveyNumbers: true,
} as const;

/** A site row as PROFILE_SITE_SELECT reads it. */
export type ProfileSiteRow = {
  name: string;
  code: string;
  slug: string;
  status: SiteStatus;
  statusChangedAt: Date;
  addressLine: string | null;
  addressLocality: string | null;
  addressTaluka: string | null;
  addressDistrict: string | null;
  addressState: string | null;
  addressPin: string | null;
  lat: DecimalLike | null;
  lng: DecimalLike | null;
  totalAreaSqft: DecimalLike | null;
  surveyNumbers: string[];
};

/** The site's facts as the profile shows them, with decimals fixed to their column's places. */
export function profileSiteOf(row: ProfileSiteRow): ProfileSite {
  return {
    name: row.name,
    code: row.code,
    slug: row.slug,
    status: row.status,
    statusChangedAt: row.statusChangedAt,
    address: {
      line: row.addressLine,
      locality: row.addressLocality,
      taluka: row.addressTaluka,
      district: row.addressDistrict,
      state: row.addressState,
      pin: row.addressPin,
    },
    location:
      row.lat && row.lng ? { lat: row.lat.toFixed(COORDINATE_PLACES), lng: row.lng.toFixed(COORDINATE_PLACES) } : null,
    totalAreaSqft: row.totalAreaSqft ? row.totalAreaSqft.toFixed(2) : null,
    surveyNumbers: row.surveyNumbers,
  };
}

/** The live approval columns the profile reads, and the approvals save compares and answers with. */
export const APPROVAL_SELECT = {
  id: true,
  kind: true,
  label: true,
  number: true,
  issuedOn: true,
  expiresOn: true,
} as const;

export type ApprovalRow = {
  id: string;
  kind: ApprovalKind;
  label: string | null;
  number: string;
  issuedOn: Date | null;
  expiresOn: Date | null;
};

/** The three fixed approval slots first, in their order, then the admin's own as they were added. */
function approvalOrder(a: { kind: ApprovalKind; id: string }, b: { kind: ApprovalKind; id: string }): number {
  return APPROVAL_KINDS.indexOf(a.kind) - APPROVAL_KINDS.indexOf(b.kind) || a.id.localeCompare(b.id);
}

/** The approvals as the profile shows them, with their expiry in words against today (AC-7, AC-8). */
export function profileApprovalsOf(rows: readonly ApprovalRow[], today: CalendarDate): ProfileApproval[] {
  return rows
    .map((row): ProfileApproval => {
      const expiresOn = row.expiresOn ? calendarDateOf(row.expiresOn) : null;
      return {
        id: row.id,
        kind: row.kind,
        label: row.label,
        number: row.number,
        issuedOn: row.issuedOn ? calendarDateOf(row.issuedOn) : null,
        expiresOn,
        expiry: expiryOf(expiresOn, today),
      };
    })
    .toSorted(approvalOrder);
}

/** The live owner columns the profile reads, and the owners save compares and answers with. */
export const OWNER_SELECT = { id: true, userId: true, sharePct: true, canApproveReserved: true } as const;

/** A live owner as stored, its share fixed to the column's 2 places; the profile adds the name. */
export type StoredOwner = Omit<ProfileOwner, "name">;

/** The live owner rows as read, each share fixed to 2 places, so a save compares them with what the caller read. */
export function storedOwnersOf(
  rows: readonly { id: string; userId: string; sharePct: DecimalLike; canApproveReserved: boolean }[],
): StoredOwner[] {
  return rows.map((row) => ({ ...row, sharePct: row.sharePct.toFixed(2) }));
}

/** The owners as the profile shows them (AC-9): the largest share first, then by name. */
export function profileOwnersOf(rows: readonly StoredOwner[], names: ReadonlyMap<string, string>): ProfileOwner[] {
  return rows
    .map((row): ProfileOwner => ({ ...row, name: names.get(row.userId) ?? "" }))
    .toSorted((a, b) => hundredthsOf(b.sharePct) - hundredthsOf(a.sharePct) || a.name.localeCompare(b.name));
}

/** Whether the site has any booking or payment, the rule `site_code_frozen` enforces. */
async function codeFrozenOf(tx: Transaction, scope: Scope): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ frozen: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM booking WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid)
      OR EXISTS (SELECT 1 FROM payment WHERE tenant_id = ${scope.tenantId}::uuid AND site_id = ${scope.siteId}::uuid)
      AS frozen`;
  return row?.frozen ?? false;
}

/**
 * `sites.profile` (AC-1, AC-11, AC-18): the site's record, status, and approvals for every site role; its owners
 * for builder admins, land owners, and accountants; and for builder admins what may still change, who may be an
 * owner, the launch check, and the Available and Held counts. One transaction, so today and the price list in
 * force come from one Postgres clock. Names come through the access helper for users, after the transaction.
 */
export async function siteProfile(ctx: SitesContext): Promise<SiteProfile> {
  const canSeeOwners = holds(ctx.access, "site.view_owners");
  const canEdit = holds(ctx.access, "site.edit");

  const read = await ctx.db.$transaction(async (tx) => {
    const site = await tx.site.findFirst({
      where: { id: ctx.access.siteId },
      select: { ...PROFILE_SITE_SELECT, ...HOLD_RULES_SELECT },
    });
    if (!site) throw notFound();
    const approvals = await tx.siteApproval.findMany({ select: APPROVAL_SELECT });
    const owners = canSeeOwners || canEdit ? storedOwnersOf(await tx.siteOwner.findMany({ select: OWNER_SELECT })) : [];
    const today = await todayOf(tx);
    const admin = canEdit
      ? {
          codeFrozen: await codeFrozenOf(tx, ctx.access),
          candidates: await tx.siteMember.findMany({ where: { role: "land_owner" }, select: { userId: true } }),
          missing: await launchMissingOf(tx),
          plots: await plotCountsOf(tx, ctx.access),
        }
      : null;
    return { site, approvals, owners, today, admin };
  });

  const { today } = read;
  const site = profileSiteOf(read.site);
  const approvals = profileApprovalsOf(read.approvals, today);

  const names = await userNames(ctx.resolver, [
    ...read.owners.map((owner) => owner.userId),
    ...(read.admin?.candidates.map((candidate) => candidate.userId) ?? []),
  ]);
  const owners = profileOwnersOf(read.owners, names);

  const admin: ProfileAdmin | null = read.admin
    ? {
        codeFrozen: read.admin.codeFrozen,
        slugFrozen: site.status !== "draft",
        ownerCandidates: [...new Set(read.admin.candidates.map((candidate) => candidate.userId))]
          .map((userId) => ({ userId, name: names.get(userId) ?? "" }))
          .toSorted((a, b) => a.name.localeCompare(b.name)),
        missing: read.admin.missing,
        warnings: launchWarningsOf({ approvals, address: site.address, ownerCount: owners.length, today }),
        plots: read.admin.plots,
      }
    : null;

  return {
    site,
    holdRules: holdRulesOf(read.site),
    approvals,
    ...(canSeeOwners ? { owners } : {}),
    ...(admin ? { admin } : {}),
    today,
  };
}
