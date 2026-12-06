import { Prisma } from "../prisma/generated/client";
import { setAuditContext, type AuditContext } from "./audit";
import type { Database, Transaction } from "./index";

/** A query the scoped client cannot keep inside the caller's tenant and site: a code bug (spec 0004). */
export class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScopeError";
  }
}

/** Ownership rule ids; the policy map in packages/api/src/access/policy.ts names the same ones. */
export type OwnRuleId =
  | "received_by"
  | "broker_id"
  | "broker_booking"
  | "customer_user_id"
  | "customer_self"
  | "requested_by"
  | "allocated_plot"
  | "owner_grant"
  | "document_owner";

export type Scope = {
  tenantId: string;
  /** Set in a site call: site scoped models also filter on it. */
  siteId?: string;
  /** The caller, for the ownership rules. */
  userId: string;
  /** `all` drops the ownership rules. */
  mode: "all" | "own" | "request";
  /** With `own` or `request`: rows must match one of these rules. Empty means the whole scope. */
  ownRules: readonly OwnRuleId[];
  /**
   * In a site call, Customer reads only see customers with a booking, payment, or hold on the site. Off for
   * builder admins and the super admin, who see every customer of the tenant (AC-11).
   */
  siteCustomersOnly: boolean;
  /**
   * Who the call's writes are attributed to (spec 0006): `$transaction(fn)` sets it before its first
   * statement. The procedure builders build it from ctx.access, the action, and the request id.
   */
  audit: AuditContext;
};

/** `secret` (spec 0017): never reachable through the scoped client, not even through an include or select. */
type ModelClass = "tenant-root" | "tenant" | "site-root" | "site" | "file" | "global" | "secret";

/**
 * Every model, classified. A model added to the schema fails to compile here until it is classified,
 * and an unknown model at run time throws ScopeError.
 */
const MODEL_CLASS = {
  Tenant: "tenant-root",
  TenantMember: "tenant",
  Customer: "tenant",
  NumberSequence: "tenant",
  Site: "site-root",
  SiteMember: "site",
  Plot: "site",
  Booking: "site",
  Payment: "site",
  // Spec 0005.
  Hold: "site",
  // Spec 0007.
  LayoutMap: "site",
  MapDraft: "site",
  MapShape: "site",
  // Spec 0010.
  PriceList: "site",
  // Spec 0011.
  PaymentPlan: "site",
  SiteMilestone: "site",
  BookingPlan: "site",
  Installment: "site",
  PaymentAllocation: "site",
  // Spec 0012.
  SiteApproval: "site",
  SiteOwner: "site",
  // Spec 0014.
  Request: "site",
  // Spec 0015.
  BrokerAllocation: "site",
  // Spec 0016.
  HoldExtension: "site",
  // Spec 0017: a person's KYC is the builder's, not a site's; site calls narrow it with the site KYC filter.
  KycRecord: "tenant",
  KycDocument: "tenant",
  KycConsent: "tenant",
  BookingCoApplicant: "site",
  BookingNominee: "site",
  KycDataKey: "secret",
  // Spec 0018: a launch and its registrations belong to one site.
  Launch: "site",
  LaunchRegistration: "site",
  StoredFile: "file",
  User: "global",
  Session: "global",
  Account: "global",
  Verification: "global",
  // Spec 0006: entries with no site never match a site call. The export tables are the worker's.
  AuditEvent: "site",
  AuditExportMark: "global",
  AuditExportState: "global",
} as const satisfies Record<Prisma.ModelName, ModelClass>;

/**
 * Relation fields of every model and the model each points at; the nested read check walks them.
 * A test in this package compares it with the generated client, so a new relation cannot slip by.
 */
export const RELATIONS: Record<Prisma.ModelName, Record<string, Prisma.ModelName>> = {
  Tenant: {
    members: "TenantMember",
    sites: "Site",
    siteMembers: "SiteMember",
    plots: "Plot",
    customers: "Customer",
    bookings: "Booking",
    payments: "Payment",
    numberSequences: "NumberSequence",
    storedFiles: "StoredFile",
    holds: "Hold",
    holdExtensions: "HoldExtension",
    kycRecords: "KycRecord",
    kycDocuments: "KycDocument",
    kycConsents: "KycConsent",
    coApplicants: "BookingCoApplicant",
    nominees: "BookingNominee",
  },
  TenantMember: { tenant: "Tenant", user: "User" },
  Customer: {
    tenant: "Tenant",
    user: "User",
    bookings: "Booking",
    payments: "Payment",
    holds: "Hold",
    requests: "Request",
    kycRecord: "KycRecord",
    launchRegistrations: "LaunchRegistration",
  },
  NumberSequence: { tenant: "Tenant" },
  Site: {
    tenant: "Tenant",
    members: "SiteMember",
    plots: "Plot",
    payments: "Payment",
    storedFiles: "StoredFile",
    holds: "Hold",
    layoutMaps: "LayoutMap",
    priceLists: "PriceList",
    paymentPlans: "PaymentPlan",
    milestones: "SiteMilestone",
    approvals: "SiteApproval",
    owners: "SiteOwner",
    requests: "Request",
    brokerAllocations: "BrokerAllocation",
    holdExtensions: "HoldExtension",
    coApplicants: "BookingCoApplicant",
    nominees: "BookingNominee",
    launches: "Launch",
  },
  SiteMember: { tenant: "Tenant", site: "Site", user: "User" },
  Plot: {
    tenant: "Tenant",
    site: "Site",
    siteOwner: "SiteOwner",
    bookings: "Booking",
    holds: "Hold",
    mapShapes: "MapShape",
    requests: "Request",
    brokerAllocations: "BrokerAllocation",
  },
  Booking: {
    tenant: "Tenant",
    plot: "Plot",
    customer: "Customer",
    broker: "User",
    previousBooking: "Booking",
    nextBookings: "Booking",
    payments: "Payment",
    hold: "Hold",
    priceList: "PriceList",
    plans: "BookingPlan",
    installments: "Installment",
    allocations: "PaymentAllocation",
    siteOwner: "SiteOwner",
    coApplicants: "BookingCoApplicant",
    nominees: "BookingNominee",
  },
  Payment: {
    tenant: "Tenant",
    site: "Site",
    customer: "Customer",
    booking: "Booking",
    reverses: "Payment",
    reversedBy: "Payment",
    allocations: "PaymentAllocation",
    hold: "Hold",
    refundOf: "Payment",
    refunds: "Payment",
    launchRegistration: "LaunchRegistration",
  },
  Hold: {
    tenant: "Tenant",
    site: "Site",
    plot: "Plot",
    customer: "Customer",
    broker: "User",
    booking: "Booking",
    priceList: "PriceList",
    request: "Request",
    tokens: "Payment",
    extensions: "HoldExtension",
  },
  HoldExtension: { tenant: "Tenant", site: "Site", hold: "Hold" },
  LayoutMap: {
    site: "Site",
    basedOn: "LayoutMap",
    copies: "LayoutMap",
    sourceFile: "StoredFile",
    backgroundFile: "StoredFile",
    previewFile: "StoredFile",
    draft: "MapDraft",
    shapes: "MapShape",
  },
  MapDraft: { layoutMap: "LayoutMap", lockHolder: "User" },
  MapShape: { layoutMap: "LayoutMap", plot: "Plot" },
  PriceList: { site: "Site", basedOn: "PriceList", copies: "PriceList", holds: "Hold", bookings: "Booking" },
  PaymentPlan: { site: "Site", bookingPlans: "BookingPlan" },
  SiteMilestone: { site: "Site", installments: "Installment" },
  BookingPlan: { booking: "Booking", paymentPlan: "PaymentPlan", installments: "Installment", ended: "Installment" },
  Installment: {
    booking: "Booking",
    bookingPlan: "BookingPlan",
    endedBy: "BookingPlan",
    milestone: "SiteMilestone",
    allocations: "PaymentAllocation",
  },
  PaymentAllocation: { payment: "Payment", booking: "Booking", installment: "Installment" },
  SiteApproval: { site: "Site" },
  SiteOwner: { site: "Site", user: "User", plots: "Plot", requests: "Request", bookings: "Booking" },
  Request: {
    site: "Site",
    plot: "Plot",
    customer: "Customer",
    siteOwner: "SiteOwner",
    hold: "Hold",
    broker: "User",
  },
  BrokerAllocation: { site: "Site", plot: "Plot", broker: "User", ender: "User" },
  Launch: { site: "Site", registrations: "LaunchRegistration" },
  LaunchRegistration: { launch: "Launch", customer: "Customer", fees: "Payment" },
  KycRecord: {
    tenant: "Tenant",
    customer: "Customer",
    dataKey: "KycDataKey",
    documents: "KycDocument",
    consents: "KycConsent",
    coApplicant: "BookingCoApplicant",
  },
  KycDataKey: { kycRecord: "KycRecord" },
  KycDocument: { tenant: "Tenant", kycRecord: "KycRecord", storedFile: "StoredFile" },
  KycConsent: { tenant: "Tenant", kycRecord: "KycRecord" },
  BookingCoApplicant: { tenant: "Tenant", site: "Site", booking: "Booking", kycRecord: "KycRecord" },
  BookingNominee: { tenant: "Tenant", site: "Site", booking: "Booking" },
  StoredFile: {
    tenant: "Tenant",
    site: "Site",
    layoutMapSources: "LayoutMap",
    layoutMapBackgrounds: "LayoutMap",
    layoutMapPreviews: "LayoutMap",
    kycDocument: "KycDocument",
  },
  User: {
    sessions: "Session",
    accounts: "Account",
    tenantMemberships: "TenantMember",
    siteMemberships: "SiteMember",
    customers: "Customer",
    brokeredBookings: "Booking",
    brokeredHolds: "Hold",
    brokeredRequests: "Request",
    mapDraftLocks: "MapDraft",
    siteOwnerships: "SiteOwner",
    brokerAllocations: "BrokerAllocation",
    endedBrokerAllocations: "BrokerAllocation",
  },
  Session: { user: "User" },
  Account: { user: "User" },
  Verification: {},
  AuditEvent: {},
  AuditExportMark: {},
  AuditExportState: {},
};

/**
 * In a site call, these relations reach rows of other sites, so a nested read must pin the call's
 * site: `where: { siteId }` (`where: { id: siteId }` for `Tenant.sites`). `Tenant.customers` cannot be
 * pinned that way, so it is refused while the site customer filter is on.
 */
const SITE_PINNED: Partial<Record<Prisma.ModelName, Record<string, "siteId" | "id">>> = {
  Tenant: {
    sites: "id",
    siteMembers: "siteId",
    plots: "siteId",
    bookings: "siteId",
    payments: "siteId",
    storedFiles: "siteId",
    holds: "siteId",
    coApplicants: "siteId",
    nominees: "siteId",
  },
  Customer: { bookings: "siteId", payments: "siteId", holds: "siteId", requests: "siteId" },
};

/**
 * Tenant relations a site call may not walk (spec 0017): they would skip the site KYC filter, so read the model at
 * the top level instead.
 */
const SITE_UNREACHABLE: Partial<Record<Prisma.ModelName, ReadonlySet<string>>> = {
  Tenant: new Set(["kycRecords", "kycDocuments", "kycConsents"]),
};

const READS: ReadonlySet<string> = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
]);
const CREATES: ReadonlySet<string> = new Set(["create", "createMany", "createManyAndReturn"]);
const UPDATES: ReadonlySet<string> = new Set(["update", "updateMany", "updateManyAndReturn"]);
const DELETES: ReadonlySet<string> = new Set(["delete", "deleteMany"]);
const WRITES: ReadonlySet<string> = new Set([...CREATES, ...UPDATES, ...DELETES, "upsert"]);
const RAW_SQL: ReadonlySet<string> = new Set(["$executeRaw", "$executeRawUnsafe", "$queryRaw", "$queryRawUnsafe"]);

/** The client property of every model: `plot`, `tenantMember`, ... */
const DELEGATES: ReadonlySet<string> = new Set(
  Object.keys(MODEL_CLASS).map((model) => model.charAt(0).toLowerCase() + model.slice(1)),
);

const outsideAudit = (what: string) =>
  Promise.reject(
    new ScopeError(`write outside an audited transaction: run ${what} inside ctx.db.$transaction(async (tx) => ...)`),
  );

type Bag = Record<PropertyKey, unknown>;

/** A model delegate whose writes throw: outside a transaction only reads are allowed. */
function readOnlyDelegate(delegate: object, name: string): object {
  return new Proxy(delegate, {
    get(target, property) {
      if (typeof property === "string" && WRITES.has(property)) return () => outsideAudit(`${name}.${property}`);
      const value = (target as Bag)[property];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Every write through the client happens in a transaction that carries the call's audit context
 * (spec 0006): the scoped client always, and `superAdminProcedure`'s unscoped one. Outside one, writes and raw SQL throw ScopeError, and so does the array
 * form of `$transaction`, which cannot set the context first. Inside, `tx` is the scoped client as
 * before, raw SQL included (the triggers cover it like anything else).
 */
export function createAuditedClient(client: Database, audit: AuditContext): Database {
  return new Proxy(client, {
    get(target, property) {
      if (property === "$transaction") {
        return (work: unknown, options?: { maxWait?: number; timeout?: number }) => {
          if (typeof work !== "function") {
            return Promise.reject(
              new ScopeError(
                "write outside an audited transaction: the array form of $transaction cannot set the audit context; pass a function",
              ),
            );
          }
          return target.$transaction(async (tx) => {
            await setAuditContext(tx, audit);
            return (work as (tx: Transaction) => Promise<unknown>)(tx);
          }, options);
        };
      }
      if (typeof property === "string" && RAW_SQL.has(property)) return () => outsideAudit(property);
      const value = (target as unknown as Bag)[property];
      if (typeof property === "string" && DELEGATES.has(property) && value && typeof value === "object") {
        return readOnlyDelegate(value, property);
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

type Where = Record<string, unknown>;
type Args = Record<string, unknown>;

const MATCH_NOTHING: Where = { id: { in: [] } };

/** Spec 0017: in mode `own` these are reached only by a customer, through their own buyer record. */
const KYC_MODELS: ReadonlySet<Prisma.ModelName> = new Set([
  "KycRecord",
  "KycDocument",
  "KycConsent",
  "BookingCoApplicant",
  "BookingNominee",
]);

/**
 * A customer's own KYC (spec 0017, AC-15): their buyer record and its documents and consents, never a co applicant's,
 * and never co applicants or nominees. Every other ownership rule reaches no KYC row at all.
 */
function kycRuleFilter(rule: OwnRuleId, model: Prisma.ModelName, userId: string): Where {
  if (rule !== "customer_user_id" && rule !== "customer_self") return MATCH_NOTHING;
  const ownRecord: Where = { kind: "buyer", customer: { is: { userId } } };
  if (model === "KycRecord") return ownRecord;
  if (model === "KycDocument" || model === "KycConsent") return { kycRecord: { is: ownRecord } };
  return MATCH_NOTHING;
}

/**
 * The customers of one site: a booking, payment, hold, or launch registration there (a walk in buyer who has only held
 * counts, spec 0005; one who has only registered for the launch counts, spec 0018).
 */
function siteCustomerFilter(siteId: string): Where {
  return {
    OR: [
      { bookings: { some: { siteId } } },
      { payments: { some: { siteId } } },
      { holds: { some: { siteId } } },
      { launchRegistrations: { some: { siteId } } },
    ],
  };
}

/**
 * The site KYC filter (spec 0017): in a site call, the records of the site's customers and of its live co applicants,
 * so a removed co applicant's record is out of reach on screen.
 */
function siteKycFilter(siteId: string): Where {
  return {
    OR: [{ customer: { is: siteCustomerFilter(siteId) } }, { coApplicant: { is: { siteId, deletedAt: null } } }],
  };
}

/** Rows that hang off one booking (spec 0011); the ownership rules reach them through it. */
const BOOKING_CHILDREN: ReadonlySet<Prisma.ModelName> = new Set(["BookingPlan", "Installment", "PaymentAllocation"]);

/**
 * One ownership rule's filter on one model, or undefined when the rule does not narrow that model.
 * Rules whose data arrives with a later feature match nothing on every model until then.
 */
function ruleFilter(rule: OwnRuleId, model: Prisma.ModelName, userId: string): Where | undefined {
  if (KYC_MODELS.has(model)) return kycRuleFilter(rule, model, userId);
  switch (rule) {
    case "received_by":
      return model === "Payment" ? { receivedBy: userId } : undefined;
    case "broker_id":
      // Spec 0015: a broker's own allocations, ended ones included; callers add the live condition themselves.
      if (model === "Booking" || model === "Hold" || model === "BrokerAllocation") return { brokerId: userId };
      // Spec 0016: an extension belongs to whoever owns its hold.
      if (model === "HoldExtension") return { hold: { is: { brokerId: userId } } };
      // Spec 0011: a booking's plans, rows, and allocations belong to whoever owns the booking.
      if (BOOKING_CHILDREN.has(model)) return { booking: { is: { brokerId: userId } } };
      return undefined;
    case "broker_booking":
      // Payments with no booking are excluded.
      return model === "Payment" ? { booking: { is: { brokerId: userId } } } : undefined;
    case "customer_user_id":
    case "customer_self":
      if (model === "Customer") return { userId };
      // Spec 0014: a request is the buyer's when it is for their own customer row.
      // Spec 0018: a launch registration too. A launch itself is narrowed by site only: its fields are public.
      if (
        model === "Booking" ||
        model === "Payment" ||
        model === "Hold" ||
        model === "Request" ||
        model === "LaunchRegistration"
      )
        return { customer: { is: { userId } } };
      if (model === "HoldExtension") return { hold: { is: { customer: { is: { userId } } } } };
      if (BOOKING_CHILDREN.has(model)) return { booking: { is: { customer: { is: { userId } } } } };
      return undefined;
    case "requested_by":
      // Spec 0014: the requests the caller sent.
      return model === "Request" ? { requestedBy: userId } : undefined;
    case "owner_grant":
      // Spec 0014, AC-8: a request on a site where the caller is a live owner with "Can approve reserved plot
      // requests" on, routed to any owner or to the caller's own row. It still matches nothing on every other model.
      if (model === "Request") {
        const approving = { userId, canApproveReserved: true, deletedAt: null };
        return {
          site: { is: { owners: { some: approving } } },
          OR: [{ siteOwnerId: null }, { siteOwner: { is: approving } }],
        };
      }
      return model === "NumberSequence" ? { scope: { in: [] } } : MATCH_NOTHING;
    case "allocated_plot":
      // Spec 0015: a plot with a live allocation for the caller. Live is read against this server's clock; the hold
      // transaction checks again against the database's now() under the plot lock. It matches nothing elsewhere.
      if (model === "Plot") {
        return {
          brokerAllocations: {
            some: { brokerId: userId, endedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
          },
        };
      }
      return model === "NumberSequence" ? { scope: { in: [] } } : MATCH_NOTHING;
    case "document_owner": // #33 booking documents
      return model === "NumberSequence" ? { scope: { in: [] } } : MATCH_NOTHING;
  }
}

function andList(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** The value of a data field, unwrapping Prisma's `{ set: value }` form. */
function fieldValue(value: unknown): unknown {
  return value && typeof value === "object" && "set" in value ? (value as { set: unknown }).set : value;
}

/**
 * The guarded client (spec 0003) narrowed to one tenant, and to one site in a site call (spec 0004).
 * Reads, updates, and deletes get the scope filters appended under `AND`, never spread over the
 * caller's keys; creates get the scope ids; anything that would leave the scope throws ScopeError.
 *
 * Writes run only inside `$transaction(fn)`, which sets the call's audit context first (spec 0006).
 *
 * Limits, by design: raw SQL is not filtered (bind tenant_id and site_id from ctx.access), and the
 * ownership rules filter top level operations only. In mode `own`, read the owned model at the top
 * level rather than through an `include` from a parent the rules do not narrow.
 */
export function createScopedClient(db: Database, scope: Scope): Database {
  const ownRules = scope.mode === "all" ? [] : scope.ownRules;

  function classOf(model: string | undefined): ModelClass {
    const modelClass = model ? (MODEL_CLASS as Record<string, ModelClass>)[model] : undefined;
    if (!modelClass) throw new ScopeError(`Model ${model ?? "(none)"} is not classified in the scoped client.`);
    return modelClass;
  }

  function scopeFilters(model: Prisma.ModelName, modelClass: ModelClass): Where[] {
    const filters: Where[] = [];
    switch (modelClass) {
      case "tenant-root":
        filters.push({ id: scope.tenantId });
        break;
      case "tenant":
        filters.push({ tenantId: scope.tenantId });
        break;
      case "site-root":
        filters.push({ tenantId: scope.tenantId });
        if (scope.siteId) filters.push({ id: scope.siteId });
        break;
      case "site":
      case "file":
        filters.push({ tenantId: scope.tenantId });
        if (scope.siteId) filters.push({ siteId: scope.siteId });
        break;
      case "global":
        throw new ScopeError(`${model} is global: reach it through a relation or a helper in packages/api/src/access.`);
      case "secret":
        throw new ScopeError(`${model} is secret: only its own module reads it, by raw SQL in a transaction.`);
    }

    if (model === "Customer" && scope.siteId && scope.siteCustomersOnly) {
      filters.push(siteCustomerFilter(scope.siteId));
    }
    if (scope.siteId && model === "KycRecord") filters.push(siteKycFilter(scope.siteId));
    if (scope.siteId && (model === "KycDocument" || model === "KycConsent")) {
      filters.push({ kycRecord: { is: siteKycFilter(scope.siteId) } });
    }

    if (ownRules.length > 0) {
      const ruleFilters = ownRules.map((rule) => ruleFilter(rule, model, scope.userId));
      // A rule that does not narrow this model leaves it whole, and so does the OR.
      if (ruleFilters.every((filter) => filter !== undefined)) {
        filters.push(ruleFilters.length === 1 ? ruleFilters[0]! : { OR: ruleFilters });
      }
    }
    return filters;
  }

  function withFilters(where: unknown, filters: Where[]): Where {
    const caller = (where ?? {}) as Where;
    return { ...caller, AND: [...andList(caller.AND), ...filters] };
  }

  function scopedCreateRow(model: Prisma.ModelName, modelClass: ModelClass, row: unknown): Args {
    if (modelClass === "tenant-root")
      throw new ScopeError("Tenants are created on the platform scope, not inside one.");
    if (modelClass === "site-root" && scope.siteId)
      throw new ScopeError("Sites are created in a tenant call, not a site call.");
    const data = (row ?? {}) as Args;
    if ("tenant" in data || "site" in data) {
      throw new ScopeError(`Create ${model} with the tenantId and siteId scalars; the scoped client sets them.`);
    }
    if ("tenantId" in data && fieldValue(data.tenantId) !== scope.tenantId) {
      throw new ScopeError(`${model} create names another tenant.`);
    }
    const scoped: Args = { ...data, tenantId: scope.tenantId };
    if ((modelClass === "site" || modelClass === "file") && scope.siteId) {
      if ("siteId" in data && fieldValue(data.siteId) !== scope.siteId) {
        throw new ScopeError(`${model} create names another site.`);
      }
      scoped.siteId = scope.siteId;
    }
    return scoped;
  }

  function checkUpdateData(model: Prisma.ModelName, modelClass: ModelClass, data: unknown) {
    const fields = (data ?? {}) as Args;
    if ("tenant" in fields || "site" in fields)
      throw new ScopeError(`An update cannot move ${model} to another tenant or site.`);
    if ("tenantId" in fields && fieldValue(fields.tenantId) !== scope.tenantId) {
      throw new ScopeError(`An update cannot move ${model} to another tenant.`);
    }
    if ("siteId" in fields && (scope.siteId === undefined || fieldValue(fields.siteId) !== scope.siteId)) {
      throw new ScopeError(`An update cannot move ${model} to another site.`);
    }
    if ((modelClass === "tenant-root" || modelClass === "site-root") && "id" in fields) {
      throw new ScopeError(`An update cannot change the id of a ${model}.`);
    }
  }

  /** Walks `include` and `select` at any depth: relations out of User, and site pinned relations in a site call. */
  function checkNestedReads(model: Prisma.ModelName, args: unknown) {
    if (!args || typeof args !== "object") return;
    for (const key of ["include", "select"] as const) {
      const shape = (args as Args)[key];
      if (!shape || typeof shape !== "object") continue;
      for (const [field, value] of Object.entries(shape as Args)) {
        if (!value) continue;
        if (field === "_count") {
          const counted = (value as Args).select;
          if (counted && typeof counted === "object") checkNestedReads(model, { select: counted });
          continue;
        }
        const target = RELATIONS[model][field];
        if (!target) continue;
        if ((MODEL_CLASS as Record<string, ModelClass>)[target] === "secret") {
          throw new ScopeError(`${model}.${field} is secret and never read through the scoped client.`);
        }
        if (model === "User") {
          throw new ScopeError(
            `User.${field} reaches outside the scope; read it through a helper in packages/api/src/access.`,
          );
        }
        if (scope.siteId) {
          if (model === "Tenant" && field === "customers" && scope.siteCustomersOnly) {
            throw new ScopeError(
              "Tenant.customers would skip the site customer filter; read Customer at the top level.",
            );
          }
          if (SITE_UNREACHABLE[model]?.has(field)) {
            throw new ScopeError(`${model}.${field} would skip the site KYC filter; read it at the top level.`);
          }
          const pin = SITE_PINNED[model]?.[field];
          const where = typeof value === "object" ? ((value as Args).where as Where | undefined) : undefined;
          if (pin && where?.[pin] !== scope.siteId) {
            throw new ScopeError(`${model}.${field} needs where: { ${pin}: <this site> } in a site call.`);
          }
        }
        if (typeof value === "object") checkNestedReads(target, value);
      }
    }
  }

  // A query extension changes no types, so the scoped client is typed as the guarded one.
  const scoped = db.$extends(
    Prisma.defineExtension({
      name: "access-scope",
      query: {
        $allModels: {
          $allOperations({ model, operation, args, query }) {
            const modelName = model as Prisma.ModelName;
            const modelClass = classOf(modelName);
            const input = (args ?? {}) as Args;
            checkNestedReads(modelName, input);

            if (READS.has(operation) || DELETES.has(operation)) {
              const filters = scopeFilters(modelName, modelClass);
              return query({ ...input, where: withFilters(input.where, filters) } as typeof args);
            }

            if (UPDATES.has(operation)) {
              const filters = scopeFilters(modelName, modelClass);
              checkUpdateData(modelName, modelClass, input.data);
              return query({ ...input, where: withFilters(input.where, filters) } as typeof args);
            }

            if (CREATES.has(operation)) {
              scopeFilters(modelName, modelClass); // throws for global models
              const data = Array.isArray(input.data)
                ? input.data.map((row) => scopedCreateRow(modelName, modelClass, row))
                : scopedCreateRow(modelName, modelClass, input.data);
              return query({ ...input, data } as typeof args);
            }

            if (operation === "upsert") {
              const filters = scopeFilters(modelName, modelClass);
              checkUpdateData(modelName, modelClass, input.update);
              return query({
                ...input,
                where: withFilters(input.where, filters),
                create: scopedCreateRow(modelName, modelClass, input.create),
              } as typeof args);
            }

            throw new ScopeError(`${operation} is not allowed through the scoped client.`);
          },
        },
      },
    }),
  ) as unknown as Database;
  return createAuditedClient(scoped, scope.audit);
}
