import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ForbiddenView } from "@/components/access/access-views";
import { getAccessMe, getSite } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { CounterScreen } from "./counter-screen";

/** What the counter's procedures accept as an id; anything else is ignored. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("counter");
  return { title: t("metaTitle") };
}

const idParam = (value: string | string[] | undefined) =>
  typeof value === "string" && UUID_PATTERN.test(value) ? value : undefined;

/**
 * The counter (spec 0005, AC-18), for `booking.create` holders. `?hold=<id>` opens a hold (Open at
 * counter); `?plot=<id>` opens Walk in with that plot (Hold for a buyer, Book now);
 * `?tab=collect&booking=<id>` opens Collect payment with that booking chosen (spec 0011, AC-12).
 * Each procedure checks its own action; this page only hides what the role cannot use.
 */
export default async function CounterPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ siteId }, query] = await Promise.all([params, searchParams]);
  // Both calls are shared with the site layout (React cache), which already checked access.
  const [site, me] = await Promise.all([getSite(siteId), getAccessMe()]);
  if (!site.ok || !me.ok) notFound();
  const { actions } = siteAccessOf(me.data, siteId);
  if (actions["booking.create"] !== "all") return <ForbiddenView reason="no_permission" />;

  return (
    <CounterScreen
      siteId={siteId}
      siteName={site.data.name}
      canRelease={actions["hold.release"] === "all"}
      canDiscount={actions["booking.discount"] === "all"}
      canTakeSetAside={actions["booking.book_reserved"] === "all"}
      canViewHistory={actions["audit.view"] === "all"}
      canCollect={actions["payment.record"] === "all"}
      canExtend={actions["hold.extend"] === "all"}
      initialHoldId={idParam(query.hold)}
      initialPlotId={idParam(query.plot)}
      initialTab={query.tab === "collect" || query.tab === "refunds" ? query.tab : undefined}
      initialBookingId={idParam(query.booking)}
    />
  );
}
