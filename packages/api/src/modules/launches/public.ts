import { notFound } from "../../access/errors";
import { readPublicLaunch, type PublicLaunch } from "../../access/public-launch";
import type { Context } from "../../context";
import { BookingError } from "../bookings/errors";
import { logLaunch } from "./launch";

/** Reads of the public launch page one client address may make in a minute (AC-18). */
export const LAUNCH_PAGE_READS_PER_MINUTE = 60;

/**
 * `launches.publicPage` (AC-5, AC-18): the public launch page's data, for anyone, by the site's slug. A call that came
 * through Caddy counts against its client address, 60 a minute (`rate_limited` past that); the Next server's own
 * renders arrive with no forwarded address and are not limited. An unknown slug, a deleted site, or a Draft site is
 * NOT_FOUND. The log carries the launch id and the state, never the slug with anything personal.
 */
export async function publicPage(ctx: Context, input: { slug: string }): Promise<PublicLaunch> {
  if (ctx.forwardedFor && !(await ctx.live.countLaunchPageRead(ctx.forwardedFor, LAUNCH_PAGE_READS_PER_MINUTE))) {
    logLaunch(ctx, { action: "launches.publicPage", outcome: "rate_limited" });
    throw new BookingError("rate_limited");
  }
  const page = await readPublicLaunch(ctx.resolver, input.slug, ctx.selfRegistration);
  if (!page) {
    logLaunch(ctx, { action: "launches.publicPage", outcome: "not_found" });
    throw notFound();
  }
  logLaunch(ctx, { action: "launches.publicPage", outcome: page.state, launchId: page.launch?.id });
  return page;
}
