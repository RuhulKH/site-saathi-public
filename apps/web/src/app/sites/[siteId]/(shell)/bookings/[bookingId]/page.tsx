import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getAccessMe, type AccessMe } from "@/lib/server-api";
import { siteAccessOf, type SiteActions } from "@/lib/site-access";

import { BookingScreen } from "./booking-screen";

/** Where a builder admin (or the super admin) sets the site builder's privacy contact (spec 0017, AC-9), else null. */
function builderSettingsHrefOf(me: AccessMe, siteId: string) {
  const tenantId = me.sites.find((site) => site.id === siteId)?.tenantId;
  if (!tenantId) return null;
  const admin = me.tenants.find((tenant) => tenant.id === tenantId)?.roles.includes("builder_admin") ?? false;
  return admin || me.isSuperAdmin ? `/builders/${tenantId}/settings` : null;
}

/** What `bookings.detail` accepts as an id (z.uuid()); anything else names no booking. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Promise<{ siteId: string; bookingId: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("schedule");
  return { title: t("booking.metaTitle") };
}

/**
 * A booking with its plan, schedule, totals, payments, and plan history (spec 0011, AC-11). The site layout
 * checked the site; `bookings.detail` checks `booking.view` (customers and brokers only their own). Collect
 * payment shows with `payment.record`, Change plan with `booking.change_plan`, History with `audit.view`, and the KYC
 * section (spec 0017) with `customer.view_kyc` mode `all`, editable with `customer.edit_kyc`; the server checks each again.
 */
export default async function BookingPage({ params }: { params: Params }) {
  const { siteId, bookingId } = await params;
  if (!UUID_PATTERN.test(bookingId)) notFound();
  const me = await getAccessMe();
  const actions: SiteActions = me.ok ? siteAccessOf(me.data, siteId).actions : {};

  return (
    <BookingScreen
      siteId={siteId}
      bookingId={bookingId}
      canCollect={actions["payment.record"] === "all"}
      canChangePlan={actions["booking.change_plan"] === "all"}
      canViewHistory={actions["audit.view"] === "all"}
      kyc={{
        canView: actions["customer.view_kyc"] === "all",
        canEdit: actions["customer.edit_kyc"] === "all",
        canVerify: actions["customer.verify_kyc"] === "all",
        canViewDocuments: actions["customer.view_kyc_documents"] === "all",
        canEditParties: actions["booking.edit_parties"] === "all",
        builderSettingsHref: me.ok ? builderSettingsHrefOf(me.data, siteId) : null,
      }}
    />
  );
}
