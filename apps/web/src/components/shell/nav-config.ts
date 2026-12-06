import { isAllowed, type Action, type Mode } from "@site-saathi/api/access/policy";
import type { Messages } from "@site-saathi/i18n/messages";
import {
  BadgeIndianRupeeIcon,
  CalendarClockIcon,
  ClipboardListIcon,
  HandCoinsIcon,
  InboxIcon,
  LandPlotIcon,
  LayoutDashboardIcon,
  MapIcon,
  QrCodeIcon,
  TicketIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import type { Route } from "next";

export type NavItem = {
  id: string;
  /** A key in `nav.json`; a literal, never built from a template string. */
  labelKey: `items.${keyof Messages["nav"]["items"]}`;
  /** The screen's path under `/sites/[siteId]`. */
  segment: string;
  icon: LucideIcon;
  /** The action the screen's procedures declare; the item shows when the user holds it on the site. */
  action: Action;
  /** Show the item only when the action is held in exactly this mode (spec 0018: My registration is a customer's own). */
  onlyMode?: Mode;
};

/** Every screen of a site, in order. Each feature adds its own item when it ships. */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: "dashboard",
    labelKey: "items.dashboard",
    segment: "dashboard",
    icon: LayoutDashboardIcon,
    action: "site.view",
  },
  // Spec 0012: the Site profile, its record and status path, for every site role.
  { id: "profile", labelKey: "items.siteProfile", segment: "profile", icon: ClipboardListIcon, action: "site.view" },
  // Spec 0009: Plots, the map and the status board (spec 0005); the counter for staff and builder admins.
  { id: "plots", labelKey: "items.plots", segment: "plots", icon: LandPlotIcon, action: "map.view" },
  // Spec 0014: Requests for Reserved and Owner share plots, for every role but accountants.
  { id: "requests", labelKey: "items.requests", segment: "requests", icon: InboxIcon, action: "request.view" },
  { id: "counter", labelKey: "items.counter", segment: "counter", icon: HandCoinsIcon, action: "booking.create" },
  // Spec 0011: Dues, who owes what, for builder admins, staff, and accountants.
  { id: "dues", labelKey: "items.dues", segment: "dues", icon: WalletIcon, action: "dues.view" },
  // Spec 0018: the launch, its registrations, and their fees, for builder admins and site staff.
  { id: "launch", labelKey: "items.launch", segment: "launch", icon: TicketIcon, action: "launch.view" },
  // Spec 0018, AC-9: a customer's own launch registration, KYC basics, and pass.
  {
    id: "registration",
    labelKey: "items.myRegistration",
    segment: "registration",
    icon: QrCodeIcon,
    action: "registration.view",
    onlyMode: "own",
  },
  // Spec 0007: Map setup and the editor, for builder admins.
  { id: "map", labelKey: "items.mapSetup", segment: "map", icon: MapIcon, action: "site.edit" },
  // Spec 0010: Prices, for builder admins and accountants.
  { id: "prices", labelKey: "items.prices", segment: "prices", icon: BadgeIndianRupeeIcon, action: "price_list.view" },
  // Spec 0011: Payment plans and stages, for builder admins and accountants.
  {
    id: "payment-plans",
    labelKey: "items.paymentPlans",
    segment: "payment-plans",
    icon: CalendarClockIcon,
    action: "price_list.view",
  },
];

/** A screen of one site. */
export function siteHref(siteId: string, segment: string): Route {
  return `/sites/${siteId}/${segment}` as Route;
}

/**
 * The items the user may see on a site, from `access.me`'s actions for it. The server still decides:
 * a hidden item is a convenience, not the check.
 */
export function navItemsFor<T extends { action: Action; onlyMode?: Mode }>(
  items: readonly T[],
  actions: Partial<Record<Action, Mode>>,
): T[] {
  return items.filter((item) => {
    const mode = actions[item.action] ?? "none";
    return item.onlyMode ? mode === item.onlyMode : isAllowed(mode);
  });
}
