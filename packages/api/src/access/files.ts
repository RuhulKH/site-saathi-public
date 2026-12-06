import { createScopedClient } from "@site-saathi/db";

import { recordAuditEvent } from "../audit/events";
import { FILE_KINDS, isKnownKind } from "../modules/files/service";
import type { KycDocumentType } from "../modules/kyc/rules";
import { canSeePlan, planModeOf, type PlanVersion } from "../modules/maps/plan-access";
import { forbidden, withIds } from "./errors";
import { holdsMembershipIn, type AccessResolver, type CallerSession, type SiteAccess } from "./resolver";

export type StoredFileAccessRow = {
  id: string;
  kind: string;
  tenantId: string | null;
  siteId: string | null;
  createdBy: string | null;
};

/** Whose KYC document a file is (spec 0017), for the view event and the decrypt. */
export type KycDocumentRef = {
  tenantId: string;
  recordId: string;
  type: KycDocumentType;
  /** The reader is the super admin (recorded on the view event). */
  superAdmin: boolean;
};

/** Who read the file, for the super admin log line when they read outside their memberships. */
export type FileReader = {
  userId: string;
  action: string;
  tenantId?: string;
  siteId?: string;
  superAdminOutside: boolean;
  /** Set for a KYC document: the route records the view before any bytes are sent (AC-7). */
  kycDocument?: KycDocumentRef;
};

/**
 * Who may open a KYC photo (spec 0017, AC-6): the super admin (outside access when they hold no builder admin role
 * there), a builder admin of the file's tenant (not suspended), or the customer whose own buyer record it is. Site
 * staff, brokers, land owners, accountants, and other customers are refused, and the route audits the denial.
 */
async function checkKycDocumentAccess(
  resolver: AccessResolver,
  session: CallerSession | null,
  file: StoredFileAccessRow & { tenantId: string },
): Promise<FileReader> {
  const { caller, profile } = await resolver.profile(session);
  const ids = { userId: caller.userId, tenantId: file.tenantId, action: "customer.view_kyc_documents" };
  const document = await resolver.unscopedDb.kycDocument.findFirst({
    where: { tenantId: file.tenantId, storedFileId: file.id },
    select: { kycRecordId: true, type: true, kycRecord: { select: { kind: true, customerId: true } } },
  });
  if (!document) throw withIds(forbidden("no_permission"), ids);
  const owner =
    document.kycRecord.kind === "buyer" && document.kycRecord.customerId
      ? await resolver.unscopedDb.customer.findFirst({
          where: { tenantId: file.tenantId, id: document.kycRecord.customerId },
          select: { userId: true },
        })
      : null;
  const ref = { tenantId: file.tenantId, recordId: document.kycRecordId, type: document.type };
  const isAdmin = profile.tenants[file.tenantId]?.includes("builder_admin") ?? false;
  if (caller.isSuperAdmin) {
    return { ...ids, superAdminOutside: !isAdmin, kycDocument: { ...ref, superAdmin: true } };
  }
  const tenant = await resolver.source.tenant(file.tenantId);
  if (isAdmin || (owner?.userId !== undefined && owner.userId === caller.userId)) {
    if (tenant?.status === "suspended") throw withIds(forbidden("tenant_suspended"), ids);
    return { ...ids, superAdminOutside: false, kycDocument: { ...ref, superAdmin: false } };
  }
  const outside = !holdsMembershipIn(profile, file.tenantId);
  throw withIds(forbidden(outside ? "no_role_on_tenant" : "no_permission"), { ...ids, outside });
}

/**
 * The `kyc.document_viewed` event (spec 0017, AC-7): ids and the document type only, filed under the file's tenant and
 * no site, written through the access layer's unscoped client before the route sends a byte.
 */
export function recordKycDocumentView(
  resolver: Pick<AccessResolver, "unscopedDb">,
  reader: { userId: string; kycDocument: KycDocumentRef },
  requestId: string,
) {
  return recordAuditEvent(resolver.unscopedDb, {
    tenantId: reader.kycDocument.tenantId,
    siteId: null,
    entityType: "kyc_record",
    entityId: reader.kycDocument.recordId,
    action: "kyc.document_viewed",
    outcome: "success",
    reason: reader.kycDocument.type,
    actor: { type: "user", id: reader.userId, superAdmin: reader.kycDocument.superAdmin },
    requestId,
  });
}

/**
 * Who may read one stored file (AC-21). A file of an unknown kind or with no tenant (written before
 * spec 0003): its uploader or the super admin. A tenant file with no site: that tenant's builder
 * admins. A site file: the kind's view action on the file's site, with its ownership rules; a file on
 * a soft deleted site is NOT_FOUND. A map preview also follows the plan rule (spec 0009, AC-14).
 * Throws AccessError otherwise.
 */
export async function checkFileAccess(
  resolver: AccessResolver,
  session: CallerSession | null,
  file: StoredFileAccessRow,
): Promise<FileReader> {
  if (!isKnownKind(file.kind) || file.tenantId === null) {
    const { caller } = await resolver.profile(session);
    const ids = { userId: caller.userId, action: "file.view" };
    if (file.createdBy === caller.userId) return { ...ids, superAdminOutside: false };
    if (caller.isSuperAdmin) return { ...ids, superAdminOutside: true };
    throw withIds(forbidden("no_permission"), ids);
  }

  if (file.kind === "kyc_document")
    return checkKycDocumentAccess(resolver, session, { ...file, tenantId: file.tenantId });

  if (file.siteId === null) {
    const { caller, profile } = await resolver.profile(session);
    const ids = { userId: caller.userId, tenantId: file.tenantId, action: "file.view" };
    const isAdmin = profile.tenants[file.tenantId]?.includes("builder_admin") ?? false;
    if (caller.isSuperAdmin) return { ...ids, superAdminOutside: !isAdmin };
    // Not through the resolver, so it marks an outsider itself, with the resolver's test (spec 0006, AC-8).
    if (!isAdmin) {
      throw withIds(forbidden("no_role_on_tenant"), { ...ids, outside: !holdsMembershipIn(profile, file.tenantId) });
    }
    const tenant = await resolver.source.tenant(file.tenantId);
    if (tenant?.status === "suspended") throw withIds(forbidden("tenant_suspended"), ids);
    return { ...ids, superAdminOutside: false };
  }

  const kind = FILE_KINDS[file.kind];
  const access = await resolver.site(session, file.siteId, kind.viewAction);
  const ids = { userId: access.userId, tenantId: access.tenantId, siteId: access.siteId, action: access.action };
  if (access.tenantId !== file.tenantId) throw withIds(forbidden("no_role_on_site"), ids);
  if (file.kind === "map_preview") await checkPlanRule(resolver, session, access, file.id);

  if (access.mode !== "all" && access.ownRules.length > 0) {
    const scoped = createScopedClient(resolver.unscopedDb, {
      tenantId: access.tenantId,
      siteId: access.siteId,
      userId: access.userId,
      mode: access.mode,
      ownRules: access.ownRules,
      siteCustomersOnly: access.siteCustomersOnly,
      // Read only: a file read writes nothing.
      audit: { actorType: "user", actorId: access.userId, superAdmin: access.isSuperAdmin, action: access.action },
    });
    const owned = await scoped.storedFile.findUnique({ where: { id: file.id }, select: { id: true } });
    if (!owned) throw withIds(forbidden("not_owner"), ids);
  }
  return { ...ids, superAdminOutside: access.superAdminOutside };
}

/**
 * The plan rule for a map preview (spec 0009, "The plan rule"). Every version whose `preview_file_id` is
 * the file counts (a copied draft shares its published row's file): the site's published version makes
 * it `current`, else an archived one `archived`; a file only drafts point at needs `site.edit`.
 * `site.show_plan` is read fresh on every call, never from a cache.
 */
async function checkPlanRule(
  resolver: AccessResolver,
  session: CallerSession | null,
  access: SiteAccess,
  fileId: string,
): Promise<void> {
  const where = { tenantId: access.tenantId, siteId: access.siteId };
  const [versions, site] = await Promise.all([
    resolver.unscopedDb.layoutMap.findMany({ where: { ...where, previewFileId: fileId }, select: { status: true } }),
    resolver.unscopedDb.site.findFirst({
      where: { tenantId: access.tenantId, id: access.siteId },
      select: { showPlan: true },
    }),
  ]);
  const version: PlanVersion = versions.some((row) => row.status === "published")
    ? "current"
    : versions.some((row) => row.status === "archived")
      ? "archived"
      : "unpublished";
  if (version === "unpublished") {
    await resolver.site(session, access.siteId, "site.edit");
    return;
  }
  if (!canSeePlan({ planMode: planModeOf(access), showPlan: site?.showPlan ?? false, version })) {
    throw withIds(forbidden("no_permission"), {
      userId: access.userId,
      tenantId: access.tenantId,
      siteId: access.siteId,
      action: "plan.view",
    });
  }
}
