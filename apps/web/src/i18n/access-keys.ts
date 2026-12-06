import type { Role } from "@site-saathi/api/access/policy";

import type { SiteSummary } from "@/lib/server-api";

type SiteStatus = SiteSummary["status"];

/**
 * Message keys for role names (namespace `access`) and site statuses (namespace `dashboard`).
 * Typed maps of literal keys, never template strings, so a missing word fails `check-types`.
 */
export const ROLE_MESSAGE_KEYS = {
  builder_admin: "roles.builderAdmin",
  site_staff: "roles.siteStaff",
  broker: "roles.broker",
  land_owner: "roles.landOwner",
  accountant: "roles.accountant",
  customer: "roles.customer",
} as const satisfies Record<Role, string>;

export const SITE_STATUS_MESSAGE_KEYS = {
  draft: "siteStatus.draft",
  pre_launch: "siteStatus.preLaunch",
  launched: "siteStatus.launched",
  sold_out: "siteStatus.soldOut",
  closed: "siteStatus.closed",
} as const satisfies Record<SiteStatus, string>;
