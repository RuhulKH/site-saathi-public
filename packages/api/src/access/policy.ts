// The PRD permissions matrix as one typed map (spec 0004). No server dependencies: the web app
// imports this file too, so what it shows and what the server enforces come from the same rules.

/** Roles the map grants to. Super admin is not here: it always gets `all`. */
export const ROLES = ["builder_admin", "site_staff", "broker", "land_owner", "accountant", "customer"] as const;

export type Role = (typeof ROLES)[number];

/** Strongest first: `all` beats `own` beats `request` beats `none`. */
export const MODES = ["all", "own", "request", "none"] as const;

/**
 * - `all`: anything in scope.
 * - `own`: only rows the action's ownership rules match.
 * - `request`: may open a request; the direct action is refused. The ownership rules still apply.
 * - `none`: no access.
 */
export type Mode = (typeof MODES)[number];

export type Scope = "site" | "tenant" | "platform";

/** Ownership rule ids. The scoped client (packages/db/src/scope.ts) implements each filter once. */
export const OWN_RULES = [
  "received_by",
  "broker_id",
  "broker_booking",
  "customer_user_id",
  "customer_self",
  "requested_by",
  "allocated_plot",
  "owner_grant",
  "document_owner",
] as const;

export type OwnRule = (typeof OWN_RULES)[number];

/** A row of the PRD permissions matrix (`Site Saathi CRM — PRD & Project Plan.md`). */
export type PrdRow =
  | "Create / edit site & plot map"
  | "Set plot price / pricing rules"
  | "Reserve / unreserve plot"
  | "Assign plots to broker"
  | "View plot map"
  | "Select plot on launch day"
  | "Book a reserved plot"
  | "Record cash payment"
  | "Cancel booking / refund"
  | "Transfer plot to another buyer"
  | "View reports"
  | "Manage users & roles";

type RolePolicy = {
  scope: "site" | "tenant";
  modes: Record<Role, Mode>;
  /** The rules for each role whose mode is `own` or `request`. A `request` with no rules is the whole scope. */
  own?: Partial<Record<Role, readonly OwnRule[]>>;
  /** The PRD matrix row this action implements; actions this spec adds have none. */
  prd?: PrdRow;
};

type PlatformPolicy = {
  scope: "platform";
};

const NONE: Record<Role, Mode> = {
  builder_admin: "none",
  site_staff: "none",
  broker: "none",
  land_owner: "none",
  accountant: "none",
  customer: "none",
};

const ADMIN_ONLY: Record<Role, Mode> = { ...NONE, builder_admin: "all" };

const EVERYONE: Record<Role, Mode> = {
  builder_admin: "all",
  site_staff: "all",
  broker: "all",
  land_owner: "all",
  accountant: "all",
  customer: "all",
};

/**
 * Every action and who may do it. Each later feature adds its actions here when it ships; the
 * matrix test keeps every PRD row present. Super admin only actions have scope `platform`.
 */
export const POLICY = {
  "site.view": { scope: "site", modes: EVERYONE },
  "site.edit": { scope: "site", modes: ADMIN_ONLY, prd: "Create / edit site & plot map" },
  // Spec 0012: the land owners and their shares on the Site profile; everyone else gets no owners at all.
  "site.view_owners": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", land_owner: "all", accountant: "all" },
  },
  // Spec 0012: Launch site, Undo launch, Mark sold out, Close site, Reopen, and deleting a Draft site.
  "site.change_status": { scope: "site", modes: ADMIN_ONLY },
  "site.set_prices": { scope: "site", modes: ADMIN_ONLY, prd: "Set plot price / pricing rules" },
  // Spec 0010: the Prices page, upcoming versions, and history. Plot prices under the list in force are map.view.
  "price_list.view": { scope: "site", modes: { ...NONE, builder_admin: "all", accountant: "all" } },
  "plot.reserve": { scope: "site", modes: ADMIN_ONLY, prd: "Reserve / unreserve plot" },
  "plot.assign_broker": { scope: "site", modes: ADMIN_ONLY, prd: "Assign plots to broker" },
  // Spec 0015: a plot's brokers (the panel, the Broker filter, the counter's Broker field). A broker sees only
  // their own allocations; land owners, accountants, and customers receive none.
  "allocation.view": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", broker: "own" },
    own: { broker: ["broker_id"] },
  },
  "map.view": { scope: "site", modes: EVERYONE, prd: "View plot map" },
  // Spec 0009: the plan drawing behind the map; customers and brokers see it only while the site's switch is on.
  "plan.view": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", land_owner: "all", accountant: "all" },
  },
  "plot.select": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", broker: "own", customer: "own" },
    own: { broker: ["allocated_plot"], customer: ["customer_self"] },
    prd: "Select plot on launch day",
  },
  "plot.hold": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", broker: "own" },
    own: { broker: ["allocated_plot"] },
  },
  // Spec 0015: brokers never record cash (the PRD's Record cash payment row); they hold, and staff book.
  "booking.create": { scope: "site", modes: { ...NONE, builder_admin: "all", site_staff: "all" } },
  "booking.book_reserved": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "request", broker: "request", customer: "request" },
    own: { customer: ["customer_self"] },
    prd: "Book a reserved plot",
  },
  "reserved_booking.decide": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", land_owner: "own" },
    own: { land_owner: ["owner_grant"] },
    prd: "Book a reserved plot",
  },
  // Spec 0014: the Requests screen and the request block in the plot panel. A broker sees the requests they sent,
  // a customer the ones for their own buyer row.
  "request.view": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", land_owner: "all", broker: "own", customer: "own" },
    own: { broker: ["requested_by"], customer: ["customer_user_id"] },
  },
  // Spec 0014: a set aside plot's reason, note, and owner. Customers and brokers never receive them.
  "plot.view_set_aside": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", land_owner: "all", accountant: "all" },
  },
  // Spec 0010: a negotiated discount at booking, with its reason.
  "booking.discount": { scope: "site", modes: ADMIN_ONLY },
  "booking.view": {
    scope: "site",
    modes: { ...EVERYONE, broker: "own", customer: "own" },
    own: { broker: ["broker_id"], customer: ["customer_user_id"] },
  },
  "booking.cancel": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "request", customer: "request" },
    own: { customer: ["customer_user_id"] },
    prd: "Cancel booking / refund",
  },
  "booking.transfer": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "request", customer: "request" },
    own: { customer: ["customer_user_id"] },
    prd: "Transfer plot to another buyer",
  },
  // Spec 0011: move a booking to another plan, or hand edit its unpaid rows, with a reason.
  "booking.change_plan": { scope: "site", modes: ADMIN_ONLY },
  // Spec 0011: the Dues page (buyer names, mobiles, and amounts across the site).
  "dues.view": { scope: "site", modes: { ...NONE, builder_admin: "all", site_staff: "all", accountant: "all" } },
  "payment.record": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all" },
    prd: "Record cash payment",
  },
  "payment.view": {
    scope: "site",
    modes: { ...EVERYONE, broker: "own", customer: "own" },
    own: { broker: ["broker_booking"], customer: ["customer_user_id"] },
  },
  "report.collections": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "own", land_owner: "all", accountant: "all" },
    own: { site_staff: ["received_by"] },
    prd: "View reports",
  },
  "report.sales": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", broker: "own", land_owner: "all", accountant: "all" },
    own: { broker: ["broker_id"] },
    prd: "View reports",
  },
  // The site roles' `all` is still narrowed by the site customer filter in the scoped client (AC-11).
  "customer.view": {
    scope: "site",
    modes: { ...EVERYONE, customer: "own" },
    own: { customer: ["customer_user_id"] },
  },
  "customer.lookup_by_mobile": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", broker: "all" },
  },
  // Spec 0017: a person's KYC (masked numbers, occupation, address, upload dates, consent, the verified stamp). Every
  // booking.view holder sees a booking's KYC status alone; brokers, land owners, and accountants never the details. A
  // customer reaches only their own buyer record, through the `*Mine` procedures.
  "customer.view_kyc": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", customer: "own" },
    own: { customer: ["customer_user_id"] },
  },
  "customer.edit_kyc": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", customer: "own" },
    own: { customer: ["customer_user_id"] },
  },
  "customer.verify_kyc": { scope: "site", modes: { ...NONE, builder_admin: "all", site_staff: "all" } },
  // Spec 0017, AC-6: opening a KYC photo. Staff see only their own camera preview and the upload date.
  "customer.view_kyc_documents": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", customer: "own" },
    own: { customer: ["customer_user_id"] },
  },
  // Spec 0017: a booking's co applicant and nominees.
  "booking.edit_parties": { scope: "site", modes: { ...NONE, builder_admin: "all", site_staff: "all" } },
  "document.view": {
    scope: "site",
    modes: { ...EVERYONE, broker: "own", customer: "own" },
    own: { broker: ["document_owner"], customer: ["document_owner"] },
  },
  // Spec 0005: active holds (the counter queue, the plot panel) and releasing one. A broker sees and releases the
  // holds credited to them (spec 0015).
  "hold.view": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", broker: "own", land_owner: "all", customer: "own" },
    own: { broker: ["broker_id"], customer: ["customer_user_id"] },
  },
  "hold.release": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", broker: "own", customer: "own" },
    own: { broker: ["broker_id"], customer: ["customer_self"] },
  },
  // Spec 0016, AC-6: moving a hold's deadline later, with a note. Builder admins only.
  "hold.extend": { scope: "site", modes: ADMIN_ONLY },
  // Spec 0018, AC-1, AC-18: a site's launch setup (read only for staff), and its changes (admins). Fees taken on a
  // registration are counter cash (`payment.record`).
  "launch.view": { scope: "site", modes: { ...NONE, builder_admin: "all", site_staff: "all" } },
  "launch.manage": { scope: "site", modes: ADMIN_ONLY },
  // Spec 0018: the launch's registrations, and a customer's own registration, pass, and fees.
  "registration.view": {
    scope: "site",
    modes: { ...NONE, builder_admin: "all", site_staff: "all", customer: "own" },
    own: { customer: ["customer_user_id"] },
  },
  // Spec 0018, AC-10, AC-14: registering a buyer at the counter, and reissuing a pass.
  "registration.create": { scope: "site", modes: { ...NONE, builder_admin: "all", site_staff: "all" } },
  "member.manage": { scope: "tenant", modes: ADMIN_ONLY, prd: "Manage users & roles" },
  // Spec 0007: New site. The PRD row "Create / edit site & plot map" stays on site.edit.
  "site.create": { scope: "tenant", modes: ADMIN_ONLY },
  // Spec 0017: Builder settings (the DPDP privacy contact the KYC consent notice names).
  "tenant.edit_settings": { scope: "tenant", modes: ADMIN_ONLY },
  // Spec 0006: the history of a plot, booking, or payment.
  "audit.view": { scope: "site", modes: ADMIN_ONLY },
  "tenant.create": { scope: "platform" },
  "tenant.suspend": { scope: "platform" },
  "tenant.view_all": { scope: "platform" },
} as const satisfies Record<string, RolePolicy | PlatformPolicy>;

export type Action = keyof typeof POLICY;

export type SiteAction = { [A in Action]: (typeof POLICY)[A]["scope"] extends "site" ? A : never }[Action];
export type TenantAction = { [A in Action]: (typeof POLICY)[A]["scope"] extends "tenant" ? A : never }[Action];
export type PlatformAction = { [A in Action]: (typeof POLICY)[A]["scope"] extends "platform" ? A : never }[Action];

export const ACTIONS = Object.keys(POLICY) as Action[];

export const SITE_ACTIONS = ACTIONS.filter((action): action is SiteAction => POLICY[action].scope === "site");

/** What a set of roles may do for one action: the mode, and the rules that narrow it (none means the whole scope). */
export type Grant = { mode: Mode; ownRules: readonly OwnRule[] };

const NO_GRANT: Grant = { mode: "none", ownRules: [] };

export function isAction(value: unknown): value is Action {
  return typeof value === "string" && Object.hasOwn(POLICY, value);
}

/**
 * The strongest mode any of the roles grants for the action. With `all`, the rules are dropped.
 * Otherwise the rules of every role granting that same mode combine with OR; when one of those
 * roles grants it with no rules, the grant covers the whole scope. Platform actions grant nothing
 * here: only the super admin reaches them, and the resolver handles that before calling this.
 */
export function modeFor(roles: readonly Role[], action: Action): Grant {
  const policy: RolePolicy | PlatformPolicy = POLICY[action];
  if (policy.scope === "platform" || roles.length === 0) return NO_GRANT;

  const rank = (mode: Mode) => MODES.indexOf(mode);
  const mode = roles
    .map((role) => policy.modes[role])
    .reduce<Mode>((best, next) => (rank(next) < rank(best) ? next : best), "none");
  if (mode === "all" || mode === "none") return { mode, ownRules: [] };

  const granting = roles.filter((role) => policy.modes[role] === mode);
  const ruleSets = granting.map((role) => policy.own?.[role] ?? []);
  if (ruleSets.some((rules) => rules.length === 0)) return { mode, ownRules: [] };
  return { mode, ownRules: [...new Set(ruleSets.flat())] };
}

/** True when the mode lets the caller see or use the action at all (nav items, buttons). */
export function isAllowed(mode: Mode) {
  return mode !== "none";
}
