// The sample site's launch (spec 0018, Build plan): a published launch 30 days after the seed's India date, made
// through the real save and publish procedures as the seed admin, so the triggers and audit rows run as they do in
// use. Only on a site with no launch at all, so a rerun (or an admin's own launch) is left alone.
import { addDays, indiaDateOf } from "@site-saathi/api/modules/payments/dates";
import type { AppRouter } from "@site-saathi/api/routers/index";

/** A caller signed in as the seed admin. */
type Caller = ReturnType<AppRouter["createCaller"]>;

/** The privacy contact the sample builder gets when it has none, so publish (and online consent) can name one. */
export const SAMPLE_PRIVACY_CONTACT = {
  name: "Sample Privacy Officer",
  mobile: "9876500001",
  email: "privacy@sitesaathi.test",
} as const;

/** ₹100 per selection, up to 5 per customer, with the site office's number to call. */
export const SAMPLE_LAUNCH = {
  daysAhead: 30,
  feePerSelectionPaise: 10_000n,
  maxSelections: 5,
  officeMobile: "9876500000",
} as const;

/** An India wall clock time on an India date, as an instant. */
const indiaTime = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

/**
 * Sets the sample privacy contact when the builder has none, then gives the site its launch: it starts at 11:00
 * India time 30 days after the seed's India date (from the Postgres clock), online registration closes at 20:00 the
 * evening before, and selected plots are paid for by 18:00 that day. Throws on any other answer, so the seed stops
 * loudly. Returns the launches it made.
 */
export async function seedSampleLaunch(
  caller: Caller,
  { tenantId, siteId }: { tenantId: string; siteId: string },
): Promise<{ launchRows: number }> {
  if (!(await caller.builder.privacyContact({ tenantId }))) {
    await caller.builder.setPrivacyContact({ tenantId, ...SAMPLE_PRIVACY_CONTACT });
  }
  const overview = await caller.launches.get({ siteId });
  if (overview.launch) return { launchRows: 0 };

  const day = addDays(indiaDateOf(overview.now), SAMPLE_LAUNCH.daysAhead);
  const saved = await caller.launches.save({
    siteId,
    launchId: null,
    expectedVersion: null,
    values: {
      startsAt: indiaTime(day, "11:00"),
      onlineClosesAt: indiaTime(addDays(day, -1), "20:00"),
      cashDeadlineAt: indiaTime(day, "18:00"),
      feePerSelectionPaise: SAMPLE_LAUNCH.feePerSelectionPaise,
      maxSelections: SAMPLE_LAUNCH.maxSelections,
      officeMobile: SAMPLE_LAUNCH.officeMobile,
    },
  });
  if (saved.outcome !== "saved") throw new Error(`seed launch: save answered ${saved.outcome}`);
  const published = await caller.launches.publish({
    siteId,
    launchId: saved.launch.id,
    expectedVersion: saved.launch.version,
  });
  if (published.outcome !== "published") throw new Error(`seed launch: publish answered ${published.outcome}`);
  return { launchRows: 1 };
}
