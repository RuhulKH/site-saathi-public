import { z } from "zod";

import { router, superAdminProcedure } from "../index";

const LIST_ALL_DEFAULT_LIMIT = 50;

export const tenantsRouter = router({
  /** Every builder by name, for the super admin's builder picker on New site (spec 0007). */
  listAll: superAdminProcedure("tenant.view_all")
    .input(
      z.object({
        cursor: z.uuid().optional(),
        limit: z.number().int().min(1).max(100).default(LIST_ALL_DEFAULT_LIMIT),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.tenant.findMany({
        select: { id: true, name: true, status: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: input.limit + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      });
      const page = rows.slice(0, input.limit);
      return { tenants: page, nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null };
    }),
});
