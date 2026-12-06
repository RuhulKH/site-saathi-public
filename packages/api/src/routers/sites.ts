import { z } from "zod";

import { findInScopeOrThrow } from "../access/find";
import { router, siteProcedure, superAdminProcedure, tenantProcedure } from "../index";
import { SITE_CODE_PATTERN, SITE_NAME_MAX } from "../modules/maps/rules";
import { setApprovals } from "../modules/sites/approvals";
import { createSite } from "../modules/sites/create";
import { deleteSite } from "../modules/sites/delete";
import { setOwners } from "../modules/sites/owners";
import { siteProfile } from "../modules/sites/profile";
import { NOTE_MAX, SITE_MOVES, SITE_STATUSES } from "../modules/sites/rules";
import { setHoldRules } from "../modules/sites/hold-rules";
import { holdRulesInput, setApprovalsInput, setOwnersInput, updateProfileInput } from "../modules/sites/schema";
import { setShowPlan } from "../modules/sites/show-plan";
import { changeStatus } from "../modules/sites/status";
import { updateProfile } from "../modules/sites/update";

const LIST_ALL_DEFAULT_LIMIT = 50;

export const sitesRouter = router({
  /** The site the URL names, with its tenant; the site layout and dashboard read it. */
  get: siteProcedure("site.view").query(async ({ ctx }) => {
    const site = await findInScopeOrThrow(ctx, "site", ctx.access.siteId);
    const tenant = await ctx.db.tenant.findUniqueOrThrow({
      where: { id: site.tenantId },
      select: { id: true, name: true, status: true },
    });
    return { id: site.id, name: site.name, slug: site.slug, status: site.status, tenant };
  }),

  /** New site (spec 0007, AC-1): a `draft` site of the tenant; the code is uppercased as typed. */
  create: tenantProcedure("site.create")
    .input(
      z.object({
        name: z.string().trim().min(1).max(SITE_NAME_MAX),
        code: z.string().trim().toUpperCase().regex(SITE_CODE_PATTERN),
      }),
    )
    .mutation(({ ctx, input }) => createSite(ctx, input)),

  /** The Site profile (spec 0012, AC-1, AC-18): owners and the admin's checks only for callers holding them. */
  profile: siteProcedure("site.view").query(({ ctx }) => siteProfile(ctx)),

  /** One card of the Site profile (spec 0012, AC-2 to AC-6, AC-19): details, address and location, or land. */
  updateProfile: siteProcedure("site.edit")
    .input(updateProfileInput)
    .mutation(({ ctx, input }) => updateProfile(ctx, input)),

  /** The site's approvals as one list (spec 0012, AC-7, AC-19); a refused row comes back with its `rowIndex`. */
  setApprovals: siteProcedure("site.edit")
    .input(setApprovalsInput)
    .mutation(({ ctx, input }) => setApprovals(ctx, input)),

  /** The site's land owners and their shares as one list (spec 0012, AC-9, AC-19); live shares total 100.00 or none. */
  setOwners: siteProcedure("site.edit")
    .input(setOwnersInput)
    .mutation(({ ctx, input }) => setOwners(ctx, input)),

  /** A builder admin's status move (spec 0012, AC-10 to AC-15); a refusal comes back as its outcome. */
  changeStatus: siteProcedure("site.change_status")
    .input(
      z.object({
        move: z.enum(SITE_MOVES),
        expectedStatus: z.enum(SITE_STATUSES),
        note: z.string().max(NOTE_MAX).optional(),
      }),
    )
    .mutation(({ ctx, input }) => changeStatus(ctx, input)),

  /** Deletes a Draft site (spec 0012, AC-16); any other status answers `not_draft`. */
  delete: siteProcedure("site.change_status").mutation(({ ctx }) => deleteSite(ctx)),

  /** A builder admin saves the hold lengths, the token, and the broker cap (spec 0016, AC-11). */
  setHoldRules: siteProcedure("site.edit")
    .input(holdRulesInput)
    .mutation(({ ctx, input }) => setHoldRules(ctx, input)),

  /** Whether customers and brokers see the plan drawing behind the map (spec 0009, AC-15). */
  setShowPlan: siteProcedure("site.edit")
    .input(z.object({ showPlan: z.boolean() }))
    .mutation(({ ctx, input }) => setShowPlan(ctx, input.showPlan)),

  /** Every live site of every tenant, for the super admin's picker, grouped by tenant. */
  listAll: superAdminProcedure("tenant.view_all")
    .input(
      z.object({
        cursor: z.uuid().optional(),
        limit: z.number().int().min(1).max(100).default(LIST_ALL_DEFAULT_LIMIT),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.site.findMany({
        select: { id: true, name: true, tenant: { select: { id: true, name: true, status: true } } },
        // tenantId first keeps each tenant's sites together across pages.
        orderBy: [{ tenantId: "asc" }, { name: "asc" }, { id: "asc" }],
        take: input.limit + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      });
      const page = rows.slice(0, input.limit);
      return { sites: page, nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null };
    }),
});
