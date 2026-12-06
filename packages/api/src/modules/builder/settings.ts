import type { Database } from "@site-saathi/db";
import { z } from "zod";

import type { RequestLog } from "../../access/log";
import type { TenantAccess } from "../../access/resolver";
import { MOBILE_PATTERN } from "../../access/customers";
import { privacyContactOf, type PrivacyContact } from "../kyc/notice";

type BuilderContext = { db: Database; access: TenantAccess; log: RequestLog | null };

/** The builder's DPDP privacy contact (spec 0017, AC-9): a name, an Indian mobile, and an email, all required. */
export const setPrivacyContactInput = z.object({
  name: z.string().trim().min(1).max(120),
  mobile: z.string().regex(MOBILE_PATTERN),
  email: z.email().max(254),
});

export type SetPrivacyContactInput = z.infer<typeof setPrivacyContactInput>;

/** `builder.privacyContact` (AC-9): the contact the KYC consent notice names, for builder admins and the super admin. */
export async function privacyContact(ctx: BuilderContext): Promise<PrivacyContact | null> {
  const tenant = await ctx.db.tenant.findFirstOrThrow({
    select: { privacyContactName: true, privacyContactMobile: true, privacyContactEmail: true },
  });
  return privacyContactOf(tenant);
}

/**
 * `builder.setPrivacyContact` (AC-9): saves the builder's privacy contact, the only writer of these columns, in one
 * audited transaction. The tenant row's audit entry carries the change like any customer detail (spec 0006).
 */
export async function setPrivacyContact(
  ctx: BuilderContext,
  input: SetPrivacyContactInput,
): Promise<{ outcome: "saved" }> {
  await ctx.db.$transaction((tx) =>
    tx.tenant.update({
      where: { id: ctx.access.tenantId },
      data: { privacyContactName: input.name, privacyContactMobile: input.mobile, privacyContactEmail: input.email },
    }),
  );
  ctx.log?.set({ builder: { action: "builder.setPrivacyContact", tenantId: ctx.access.tenantId, outcome: "saved" } });
  return { outcome: "saved" };
}
