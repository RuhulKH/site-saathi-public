import { z } from "zod";

import { router, siteProcedure } from "../index";
import { MAX_ACKNOWLEDGEMENTS } from "../modules/maps/rules";
import {
  discardDraft,
  heartbeatDraft,
  lockDraft,
  mapOverview,
  publishedMap,
  planTable,
  publishMap,
  readDraft,
  saveDraft,
  startDraftFromPublished,
  startDraftFromUpload,
  unlockDraft,
} from "../modules/maps/service";

// Spec 0007, API surface. Every write takes the siteId and the version's layoutMapId; only builder
// admins (and the super admin) hold `site.edit`, while everyone with a site role reads the published map.

const version = z.object({ layoutMapId: z.uuid() });
const held = version.extend({ lockToken: z.uuid(), baseRevision: z.number().int().min(0) });

export const mapsRouter = router({
  /** The published version and the draft, for the map page (AC-19). */
  overview: siteProcedure("site.edit").query(({ ctx }) => mapOverview(ctx)),

  /**
   * A new draft from an uploaded plan (AC-2), or a copy of the published version (AC-14); the editor
   * takes its lock token from `maps.lock`.
   */
  startDraft: siteProcedure("site.edit")
    .input(
      z.object({
        from: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("upload"), sourceFileId: z.uuid() }),
          z.object({ kind: z.literal("published") }),
        ]),
      }),
    )
    .mutation(({ ctx, input }) =>
      input.from.kind === "upload" ? startDraftFromUpload(ctx, input.from.sourceFileId) : startDraftFromPublished(ctx),
    ),

  /** Everything the editor opens with: the plan, its canvas, the document, and who holds the lock. */
  draft: siteProcedure("site.edit")
    .input(version)
    .query(({ ctx, input }) => readDraft(ctx, input.layoutMapId)),

  /** Takes the draft's edit lock, or takes it over (AC-16). */
  lock: siteProcedure("site.edit")
    .input(version.extend({ takeOver: z.boolean().default(false) }))
    .mutation(({ ctx, input }) => lockDraft(ctx, input)),

  /** The holder's editor is still open, every 30 seconds; `lock_lost` once someone took over (AC-16). */
  heartbeat: siteProcedure("site.edit")
    .input(version.extend({ lockToken: z.uuid() }))
    .mutation(({ ctx, input }) => heartbeatDraft(ctx, input)),

  /** Frees the lock when the holder leaves the editor; idempotent. */
  unlock: siteProcedure("site.edit")
    .input(version.extend({ lockToken: z.uuid() }))
    .mutation(({ ctx, input }) => unlockDraft(ctx, input)),

  /** Saves the whole document on top of the revision it was built from (AC-17). */
  saveDraft: siteProcedure("site.edit")
    .input(held.extend({ doc: z.unknown() }))
    .mutation(({ ctx, input }) => saveDraft(ctx, input)),

  /** Publishes the draft in one audited transaction (AC-13). */
  publish: siteProcedure("site.edit")
    .input(
      held.extend({
        // Up to one warning per plot (a size mismatch) and one per size or prefix, so the cap sits above them.
        acknowledgements: z
          .array(z.object({ checkId: z.string().max(200), reason: z.string().max(500) }))
          .max(MAX_ACKNOWLEDGEMENTS)
          .default([]),
      }),
    )
    .mutation(({ ctx, input }) => publishMap(ctx, input)),

  /** Discards the draft (AC-18); a ready draft needs the lock token, one preparing or failed does not. */
  discard: siteProcedure("site.edit")
    .input(version.extend({ lockToken: z.uuid().optional() }))
    .mutation(({ ctx, input }) => discardDraft(ctx, input)),

  /** The current published version, or a named published or archived one; null with no map yet (AC-20). */
  published: siteProcedure("map.view")
    .input(z.object({ version: z.number().int().positive().optional() }))
    .query(({ ctx, input }) => publishedMap(ctx, input.version)),

  /** The current published version's plan table, for everyone who sees the map (spec 0009, AC-12). */
  planTable: siteProcedure("map.view").query(({ ctx }) => planTable(ctx)),
});
