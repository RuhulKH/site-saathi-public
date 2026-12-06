import { router, siteProcedure } from "../../index";
import { historyInput, publishInput, quoteInput, saveDraftInput, versionInput } from "./schema";
import {
  currentPrices,
  discardDraft,
  priceHistory,
  priceListVersion,
  priceOverview,
  publishPrices,
  quotePrice,
  saveDraft,
  startDraft,
  withdrawPrices,
} from "./service";

// Expected business results come back as a typed `outcome` union, never as an error (spec 0010).

export const pricesRouter = router({
  /** The list in force, without its note, for everyone who sees the map (AC-9). */
  current: siteProcedure("map.view").query(({ ctx }) => currentPrices(ctx)),
  /** The price booking a hold or a Book now plot would charge now (AC-13). */
  quote: siteProcedure("booking.create")
    .input(quoteInput)
    .query(({ ctx, input }) => quotePrice(ctx, input.source)),
  /** The Prices page: the list in force, the upcoming one, and the draft for its editors (AC-1). */
  overview: siteProcedure("price_list.view").query(({ ctx }) => priceOverview(ctx)),
  /** Past, withdrawn, and discarded versions, newest first, a page at a time (AC-1). */
  history: siteProcedure("price_list.view")
    .input(historyInput)
    .query(({ ctx, input }) => priceHistory(ctx, input)),
  /** One version read only, or the draft for its editor (AC-1). */
  version: siteProcedure("price_list.view")
    .input(versionInput)
    .query(({ ctx, input }) => priceListVersion(ctx, input.priceListId)),
  /** A builder admin starts the site's one draft (AC-2). */
  startDraft: siteProcedure("site.set_prices").mutation(({ ctx }) => startDraft(ctx)),
  /** Saves the draft on its save token (AC-3). */
  saveDraft: siteProcedure("site.set_prices")
    .input(saveDraftInput)
    .mutation(({ ctx, input }) => saveDraft(ctx, input)),
  /** Discards the draft (AC-3). */
  discard: siteProcedure("site.set_prices")
    .input(versionInput)
    .mutation(({ ctx, input }) => discardDraft(ctx, input.priceListId)),
  /** Publishes the draft now, or at a time (AC-6). */
  publish: siteProcedure("site.set_prices")
    .input(publishInput)
    .mutation(({ ctx, input }) => publishPrices(ctx, input)),
  /** Withdraws an upcoming version before it takes effect (AC-8). */
  withdraw: siteProcedure("site.set_prices")
    .input(versionInput)
    .mutation(({ ctx, input }) => withdrawPrices(ctx, input.priceListId)),
});
