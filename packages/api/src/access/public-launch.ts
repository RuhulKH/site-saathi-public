import { laterEnded, pageStateOf, selectionOpensAt, type PageState } from "../modules/launches/rules";
import type { ApprovalKind, SiteAddress } from "../modules/sites/rules";
import type { AccessResolver } from "./resolver";

/** What the public launch page shows (spec 0018, AC-5): never a price, the map, a plot status, or anyone's data. */
export type PublicLaunch = {
  state: PageState;
  site: {
    name: string;
    location: { locality: string | null; district: string | null; state: string | null };
    address: SiteAddress;
    approvals: { kind: ApprovalKind; label: string | null; number: string }[];
  };
  /** The site's published launch, or null when it has none. */
  launch: {
    id: string;
    startsAt: Date;
    onlineClosesAt: Date;
    cashDeadlineAt: Date;
    selectionOpensAt: Date;
    feePerSelectionPaise: bigint;
    maxSelections: number;
    venue: { name: string | null; address: string | null } | null;
    officeMobile: string;
  } | null;
  /** Available, Held, and Booked plots, and their area range; null when there are none. */
  plots: { count: number; minAreaSqft: number; maxAreaSqft: number } | null;
};

/** The statuses the plot summary counts (AC-5): what is or was for sale at the launch. */
const SUMMARY_STATUSES = ["available", "held", "booked"] as const;

/**
 * Reads a site's public launch page by its slug (spec 0018, AC-5), past every scope: the page has no session. A
 * deleted site, a Draft site, or an unknown slug is null (not found). The state follows the page state table, from the
 * site's status, its draft or published launch, how its latest ended launch ended (`laterEnded`), Postgres's clock,
 * and the server's self registration switch. Its only reader is `launches.publicPage`.
 */
export async function readPublicLaunch(
  resolver: Pick<AccessResolver, "unscopedDb">,
  slug: string,
  selfRegistrationOn: boolean,
): Promise<PublicLaunch | null> {
  const db = resolver.unscopedDb;
  // The base client's guards add `deletedAt: null` to this read.
  const site = await db.site.findFirst({
    where: { slug },
    select: {
      id: true,
      name: true,
      status: true,
      addressLine: true,
      addressLocality: true,
      addressTaluka: true,
      addressDistrict: true,
      addressState: true,
      addressPin: true,
      approvals: {
        where: { deletedAt: null },
        select: { kind: true, label: true, number: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!site || site.status === "draft") return null;

  const ended = { status: true, closedAt: true, cancelledAt: true } as const;
  const [current, latestClosed, latestCancelled, clock, plots] = await Promise.all([
    db.launch.findFirst({ where: { siteId: site.id, status: { in: ["draft", "published"] } } }),
    db.launch.findFirst({
      where: { siteId: site.id, status: "closed" },
      orderBy: [{ closedAt: "desc" }, { id: "desc" }],
      select: ended,
    }),
    db.launch.findFirst({
      where: { siteId: site.id, status: "cancelled" },
      orderBy: [{ cancelledAt: "desc" }, { id: "desc" }],
      select: ended,
    }),
    db.$queryRaw<{ now: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS now`,
    db.plot.aggregate({
      where: { siteId: site.id, deletedAt: null, status: { in: [...SUMMARY_STATUSES] } },
      _count: { _all: true },
      _min: { areaSqft: true },
      _max: { areaSqft: true },
    }),
  ]);
  const now = clock[0]?.now;
  if (!now) throw new Error("public launch: clock_timestamp() returned no row");
  const latestEnded = laterEnded(latestClosed, latestCancelled);
  const state = pageStateOf(
    site.status,
    {
      current: current
        ? {
            status: current.status as "draft" | "published",
            startsAt: current.startsAt,
            onlineClosesAt: current.onlineClosesAt,
          }
        : null,
      latestEnded: (latestEnded?.status as "closed" | "cancelled" | undefined) ?? null,
    },
    now,
    selfRegistrationOn,
  );

  const published = current?.status === "published" ? current : null;
  return {
    state,
    site: {
      name: site.name,
      location: { locality: site.addressLocality, district: site.addressDistrict, state: site.addressState },
      address: {
        line: site.addressLine,
        locality: site.addressLocality,
        taluka: site.addressTaluka,
        district: site.addressDistrict,
        state: site.addressState,
        pin: site.addressPin,
      },
      approvals: site.approvals,
    },
    launch:
      published?.startsAt &&
      published.onlineClosesAt &&
      published.cashDeadlineAt &&
      published.feePerSelectionPaise !== null &&
      published.officeMobile
        ? {
            id: published.id,
            startsAt: published.startsAt,
            onlineClosesAt: published.onlineClosesAt,
            cashDeadlineAt: published.cashDeadlineAt,
            selectionOpensAt: selectionOpensAt(published.startsAt),
            feePerSelectionPaise: published.feePerSelectionPaise,
            maxSelections: published.maxSelections,
            venue:
              published.venueName || published.venueAddress
                ? { name: published.venueName, address: published.venueAddress }
                : null,
            officeMobile: published.officeMobile,
          }
        : null,
    plots:
      plots._count._all > 0
        ? {
            count: plots._count._all,
            minAreaSqft: Number(plots._min.areaSqft ?? 0),
            maxAreaSqft: Number(plots._max.areaSqft ?? 0),
          }
        : null,
  };
}
