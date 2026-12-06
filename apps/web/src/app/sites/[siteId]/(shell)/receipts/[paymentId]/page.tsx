import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getAccessMe } from "@/lib/server-api";
import { siteAccessOf, type SiteActions } from "@/lib/site-access";

import { ReceiptScreen } from "./receipt-screen";

/** What `payments.receipt` accepts as an id (z.uuid()); anything else names no receipt. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Promise<{ siteId: string; paymentId: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("receipt");
  return { title: t("page.metaTitle") };
}

/**
 * A booking amount receipt (spec 0005, AC-11), always a duplicate copy. The site layout checked the
 * site; `payments.receipt` checks `payment.view`, and a refusal swaps the frame for the forbidden or
 * not found view. Print shows only with `payment.record`; History with `audit.view`.
 */
export default async function ReceiptPage({ params }: { params: Params }) {
  const { siteId, paymentId } = await params;
  if (!UUID_PATTERN.test(paymentId)) notFound();
  const me = await getAccessMe();
  const actions: SiteActions = me.ok ? siteAccessOf(me.data, siteId).actions : {};

  return (
    <ReceiptScreen
      siteId={siteId}
      paymentId={paymentId}
      canPrint={actions["payment.record"] === "all"}
      canViewHistory={actions["audit.view"] === "all"}
    />
  );
}
