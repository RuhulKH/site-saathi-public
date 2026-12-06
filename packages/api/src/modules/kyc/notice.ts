import type { Database } from "@site-saathi/db";

/**
 * The consent notice version the message files carry (`kyc.notice.v1`, spec 0017, AC-8). A new wording is a new
 * version and a new message; a consent records the version it was given against.
 */
export const KYC_NOTICE_VERSION = "1";

/** The builder's DPDP privacy contact, or null while they have none (AC-9). */
export type PrivacyContact = { name: string; mobile: string; email: string };

/** What the consent notice fills in: the builder's name and privacy contact. */
export type KycNotice = { version: string; builderName: string; contact: PrivacyContact | null };

/** The tenant's privacy contact, all three fields or none (`tenant_privacy_contact_complete`). */
export function privacyContactOf(tenant: {
  privacyContactName: string | null;
  privacyContactMobile: string | null;
  privacyContactEmail: string | null;
}): PrivacyContact | null {
  const { privacyContactName: name, privacyContactMobile: mobile, privacyContactEmail: email } = tenant;
  return name && mobile && email ? { name, mobile, email } : null;
}

/**
 * `kyc.notice` (AC-8): the notice's version, the builder's name, and its privacy contact, read through the call's
 * scoped client (the tenant root), for the consent dialog.
 */
export async function noticeOf(ctx: { db: Database }): Promise<KycNotice> {
  const tenant = await ctx.db.tenant.findFirstOrThrow({
    select: { name: true, privacyContactName: true, privacyContactMobile: true, privacyContactEmail: true },
  });
  return { version: KYC_NOTICE_VERSION, builderName: tenant.name, contact: privacyContactOf(tenant) };
}
