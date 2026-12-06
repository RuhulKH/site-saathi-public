import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getAccessMe } from "@/lib/server-api";
import { siteAccessOf } from "@/lib/site-access";

import { PassScreen } from "./pass-screen";

/** What `registrations.pass` accepts as an id (z.uuid()); anything else names no registration. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Promise<{ siteId: string; registrationId: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("launch.pass");
  return { title: t("metaTitle") };
}

/**
 * A registration's QR pass to print (spec 0018, AC-14): one A5 page that prints alone, like a receipt. The site layout
 * checked the site; `registrations.pass` checks `registration.view` (a customer reaches only their own), and a refusal
 * swaps the frame for the forbidden or not found view. Back leads staff to the Launch screen, a customer to My
 * registration.
 */
export default async function PassPage({ params }: { params: Params }) {
  const { siteId, registrationId } = await params;
  if (!UUID_PATTERN.test(registrationId)) notFound();
  const me = await getAccessMe();
  const mode = me.ok ? siteAccessOf(me.data, siteId).actions["registration.view"] : undefined;
  return (
    <PassScreen
      siteId={siteId}
      registrationId={registrationId}
      backSegment={mode === "own" ? "registration" : "launch"}
    />
  );
}
