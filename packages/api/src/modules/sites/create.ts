import type { Database } from "@site-saathi/db";

import type { RequestLog } from "../../access/log";
import type { TenantAccess } from "../../access/resolver";
import { MapError } from "../maps/errors";
import { SLUG_SUFFIX_TRIES } from "../maps/rules";

/**
 * A site's slug from its name (spec 0007, AC-1): lowercase ASCII words joined by `-`, accents dropped,
 * `site` when nothing is left. "Shree Ganesh Nagar" gives `shree-ganesh-nagar`.
 */
export function slugFromName(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.length > 0 ? words.join("-") : "site";
}

/** The candidates in order: the slug itself, then `-2`, `-3`, … up to SLUG_SUFFIX_TRIES suffixes. */
export function slugCandidates(base: string): string[] {
  return [base, ...Array.from({ length: SLUG_SUFFIX_TRIES }, (_, index) => `${base}-${index + 2}`)];
}

/** The unique index a Postgres unique violation names, read from the Prisma driver adapter's error. */
function violatedIndex(error: unknown): string | null {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { originalCode?: string; constraint?: { index?: string } } } } }
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" ? (cause.constraint?.index ?? null) : null;
}

/**
 * `sites.create` (AC-1): a `draft` site of the tenant. Slugs are unique across every builder among live
 * sites, which the tenant scoped client cannot see, so a collision aborts its transaction and the next
 * suffix is tried in a new one. A code the builder already used, even on a deleted site, is refused.
 */
export async function createSite(
  ctx: { db: Database; access: TenantAccess; log: RequestLog | null },
  input: { name: string; code: string },
): Promise<{ siteId: string; slug: string }> {
  for (const slug of slugCandidates(slugFromName(input.name))) {
    try {
      const site = await ctx.db.$transaction((tx) =>
        tx.site.create({
          data: { tenantId: ctx.access.tenantId, name: input.name, slug, code: input.code },
          select: { id: true, slug: true },
        }),
      );
      ctx.log?.set({ map: { action: "create_site", siteId: site.id, outcome: "created" } });
      return { siteId: site.id, slug: site.slug };
    } catch (error) {
      const index = violatedIndex(error);
      if (index === "site_tenant_code_key") throw new MapError("site_code_taken");
      if (index !== "site_slug_key") throw error;
    }
  }
  throw new MapError("slug_unavailable");
}
