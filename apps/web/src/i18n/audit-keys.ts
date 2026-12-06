import type { HistoryEntityType } from "@site-saathi/api/audit/entity-types";
import type { useTranslations } from "next-intl";

/**
 * Message keys for the History page (namespace `audit`, spec 0006): typed maps of literal keys,
 * never template strings, so a missing word fails `check-types`. Anything with no key here falls
 * back to its raw name (AC-10). Field and value maps are keyed by the column names and values the
 * audit entries store.
 */

type Op = "insert" | "update" | "delete";

/** Any key of the `audit` namespace: the maps below are looked up by stored names at run time. */
export type AuditKey = Parameters<ReturnType<typeof useTranslations<"audit">>>[0];

type KeyMap = Readonly<Record<string, AuditKey>>;

/**
 * Records whose changes the History page words: the four with a page, holds (spec 0005), shown on a plot's and a
 * booking's, a site's approvals, owners (spec 0013), and reserved plot requests (spec 0014), shown on the site's, and
 * broker allocations (spec 0015), shown on a plot's.
 */
export type WordedEntityType =
  HistoryEntityType | "hold" | "site_approval" | "site_owner" | "request" | "broker_allocation";

/** The page title and supporting line, per record type. */
export const AUDIT_PAGE_KEYS = {
  plot: { metaTitle: "page.plot.metaTitle", title: "page.plot.title", description: "page.plot.description" },
  booking: {
    metaTitle: "page.booking.metaTitle",
    title: "page.booking.title",
    description: "page.booking.description",
  },
  payment: {
    metaTitle: "page.payment.metaTitle",
    title: "page.payment.title",
    description: "page.payment.description",
  },
  site: { metaTitle: "page.site.metaTitle", title: "page.site.title", description: "page.site.description" },
} as const satisfies Record<HistoryEntityType, Record<"metaTitle" | "title" | "description", AuditKey>>;

/** The record's name in the card header: its plot number, booking number, receipt number, or site name. */
export const AUDIT_RECORD_KEYS = {
  plot: "record.plot",
  booking: "record.booking",
  payment: "record.payment",
  site: "record.site",
} as const satisfies Record<HistoryEntityType, AuditKey>;

export const AUDIT_WHAT_KEYS = {
  plot: { insert: "what.plot.insert", update: "what.plot.update", delete: "what.plot.delete" },
  booking: { insert: "what.booking.insert", update: "what.booking.update", delete: "what.booking.delete" },
  payment: { insert: "what.payment.insert", update: "what.payment.update", delete: "what.payment.delete" },
  hold: { insert: "what.hold.insert", update: "what.hold.update", delete: "what.hold.delete" },
  site: { insert: "what.site.insert", update: "what.site.update", delete: "what.site.delete" },
  site_approval: {
    insert: "what.siteApproval.insert",
    update: "what.siteApproval.update",
    delete: "what.siteApproval.delete",
  },
  site_owner: { insert: "what.siteOwner.insert", update: "what.siteOwner.update", delete: "what.siteOwner.delete" },
  request: { insert: "what.request.insert", update: "what.request.update", delete: "what.request.delete" },
  broker_allocation: {
    insert: "what.brokerAllocation.insert",
    update: "what.brokerAllocation.update",
    delete: "what.brokerAllocation.delete",
  },
} as const satisfies Record<WordedEntityType, Record<Op, AuditKey>>;

export const AUDIT_OTHER_WHAT_KEYS = {
  insert: "what.other.insert",
  update: "what.other.update",
  delete: "what.other.delete",
} as const satisfies Record<Op, AuditKey>;

/**
 * Event entries, by the event's action. Access events store the attempted action instead, so they
 * are told apart by their outcome (denied) or the super admin flag.
 */
export const AUDIT_EVENT_KEYS: KeyMap = {
  "receipt.reprinted": "events.receiptReprinted",
  "audit.viewed": "events.auditViewed",
};

/** The action a change was made under: a procedure's policy action, or a job or script name. */
export const AUDIT_ACTION_KEYS: KeyMap = {
  "site.create": "actions.siteCreate",
  "site.edit": "actions.siteEdit",
  "site.set_prices": "actions.siteSetPrices",
  "site.change_status": "actions.siteChangeStatus",
  "site.update_profile": "actions.siteUpdateProfile",
  "site.set_approvals": "actions.siteSetApprovals",
  "site.set_owners": "actions.siteSetOwners",
  "site.delete": "actions.siteDelete",
  "site.auto_reopen": "actions.siteAutoReopen",
  "allocation.expire": "actions.allocationExpire",
  "plot.reserve": "actions.plotReserve",
  "plot.assign_broker": "actions.plotAssignBroker",
  "plot.select": "actions.plotSelect",
  "plot.hold": "actions.plotHold",
  "hold.release": "actions.holdRelease",
  "booking.create": "actions.bookingCreate",
  "booking.book_reserved": "actions.bookingBookReserved",
  "reserved_booking.decide": "actions.reservedBookingDecide",
  "booking.cancel": "actions.bookingCancel",
  "booking.transfer": "actions.bookingTransfer",
  "payment.record": "actions.paymentRecord",
  "member.manage": "actions.memberManage",
  "tenant.create": "actions.tenantCreate",
  "tenant.suspend": "actions.tenantSuspend",
  "file.upload": "actions.fileUpload",
  "receipt.reprinted": "actions.receiptReprinted",
  "audit.viewed": "actions.auditViewed",
  "script:seed": "actions.scriptSeed",
  "script:bootstrap-tenant": "actions.scriptBootstrapTenant",
  "script:add-customer": "actions.scriptAddCustomer",
  "job:maintenance:files-sweep": "actions.jobFilesSweep",
};

export const AUDIT_FIELD_KEYS: Readonly<Record<WordedEntityType, KeyMap>> = {
  plot: {
    number: "fields.plot.number",
    sort_order: "fields.plot.sortOrder",
    width_ft: "fields.plot.widthFt",
    depth_ft: "fields.plot.depthFt",
    area_sqft: "fields.plot.areaSqft",
    facing: "fields.plot.facing",
    is_corner: "fields.plot.isCorner",
    road_width_m: "fields.plot.roadWidthM",
    garden_facing: "fields.plot.gardenFacing",
    main_road: "fields.plot.mainRoad",
    tags: "fields.plot.tags",
    status: "fields.plot.status",
    reserved_reason: "fields.plot.reservedReason",
    reserved_note: "fields.plot.reservedNote",
    site_owner_id: "fields.plot.siteOwnerId",
    blocked_reason: "fields.plot.blockedReason",
    status_before_block: "fields.plot.statusBeforeBlock",
    deleted_at: "fields.plot.deletedAt",
  },
  booking: {
    number: "fields.booking.number",
    status: "fields.booking.status",
    plot_id: "fields.booking.plotId",
    customer_id: "fields.booking.customerId",
    total_paise: "fields.booking.totalPaise",
    list_price_paise: "fields.booking.listPricePaise",
    discount_paise: "fields.booking.discountPaise",
    price_snapshot: "fields.booking.priceSnapshot",
    price_list_id: "fields.booking.priceListId",
    discount_reason: "fields.booking.discountReason",
    broker_id: "fields.booking.brokerId",
    site_owner_id: "fields.booking.siteOwnerId",
    booked_by: "fields.booking.bookedBy",
    booked_at: "fields.booking.bookedAt",
    agreement_signed_at: "fields.booking.agreementSignedAt",
    no_dues_issued_at: "fields.booking.noDuesIssuedAt",
    cancelled_at: "fields.booking.cancelledAt",
    previous_booking_id: "fields.booking.previousBookingId",
  },
  payment: {
    customer_id: "fields.payment.customerId",
    booking_id: "fields.payment.bookingId",
    direction: "fields.payment.direction",
    purpose: "fields.payment.purpose",
    mode: "fields.payment.mode",
    status: "fields.payment.status",
    amount_paise: "fields.payment.amountPaise",
    received_at: "fields.payment.receivedAt",
    received_by: "fields.payment.receivedBy",
    receipt_number: "fields.payment.receiptNumber",
    client_ref: "fields.payment.clientRef",
    note: "fields.payment.note",
    reverses_payment_id: "fields.payment.reversesPaymentId",
    reversal_reason: "fields.payment.reversalReason",
  },
  hold: {
    plot_id: "fields.hold.plotId",
    customer_id: "fields.hold.customerId",
    kind: "fields.hold.kind",
    held_by: "fields.hold.heldBy",
    broker_id: "fields.hold.brokerId",
    token_paise: "fields.hold.tokenPaise",
    expires_at: "fields.hold.expiresAt",
    status: "fields.hold.status",
    ended_at: "fields.hold.endedAt",
    ended_by: "fields.hold.endedBy",
    release_reason: "fields.hold.releaseReason",
    release_note: "fields.hold.releaseNote",
    booking_id: "fields.hold.bookingId",
    restore_status: "fields.hold.restoreStatus",
  },
  site: {
    name: "fields.site.name",
    code: "fields.site.code",
    slug: "fields.site.slug",
    address_line: "fields.site.addressLine",
    address_locality: "fields.site.addressLocality",
    address_taluka: "fields.site.addressTaluka",
    address_district: "fields.site.addressDistrict",
    address_state: "fields.site.addressState",
    address_pin: "fields.site.addressPin",
    lat: "fields.site.lat",
    lng: "fields.site.lng",
    total_area_sqft: "fields.site.totalAreaSqft",
    survey_numbers: "fields.site.surveyNumbers",
    status: "fields.site.status",
    booking_approval_required: "fields.site.bookingApprovalRequired",
    show_plan: "fields.site.showPlan",
    deleted_at: "fields.site.deletedAt",
  },
  site_approval: {
    label: "fields.siteApproval.label",
    number: "fields.siteApproval.number",
    issued_on: "fields.siteApproval.issuedOn",
    expires_on: "fields.siteApproval.expiresOn",
    deleted_at: "fields.siteApproval.deletedAt",
  },
  site_owner: {
    share_pct: "fields.siteOwner.sharePct",
    can_approve_reserved: "fields.siteOwner.canApproveReserved",
    deleted_at: "fields.siteOwner.deletedAt",
  },
  request: {
    type: "fields.request.type",
    status: "fields.request.status",
    plot_id: "fields.request.plotId",
    customer_id: "fields.request.customerId",
    site_owner_id: "fields.request.siteOwnerId",
    hold_id: "fields.request.holdId",
    broker_id: "fields.request.brokerId",
    note: "fields.request.note",
    requested_by: "fields.request.requestedBy",
    decided_by: "fields.request.decidedBy",
    decided_at: "fields.request.decidedAt",
    decision_note: "fields.request.decisionNote",
    close_reason: "fields.request.closeReason",
    payload: "fields.request.payload",
  },
  broker_allocation: {
    exclusive: "fields.brokerAllocation.exclusive",
    expires_at: "fields.brokerAllocation.expiresAt",
    ended_at: "fields.brokerAllocation.endedAt",
    end_reason: "fields.brokerAllocation.endReason",
  },
};

/** Enum values in words, by entity and column. Plot statuses use STATUS_MESSAGE_KEYS instead. */
export const AUDIT_VALUE_KEYS: Readonly<Record<WordedEntityType, Readonly<Record<string, KeyMap>>>> = {
  plot: {
    facing: {
      n: "values.facing.n",
      ne: "values.facing.ne",
      e: "values.facing.e",
      se: "values.facing.se",
      s: "values.facing.s",
      sw: "values.facing.sw",
      w: "values.facing.w",
      nw: "values.facing.nw",
    },
    reserved_reason: {
      vip: "values.reservedReason.vip",
      future_price_hike: "values.reservedReason.futurePriceHike",
      legal: "values.reservedReason.legal",
      other: "values.reservedReason.other",
    },
  },
  booking: {
    status: {
      pending_approval: "values.bookingStatus.pendingApproval",
      active: "values.bookingStatus.active",
      completed: "values.bookingStatus.completed",
      cancelled: "values.bookingStatus.cancelled",
      transferred: "values.bookingStatus.transferred",
    },
  },
  payment: {
    direction: {
      incoming: "values.paymentDirection.incoming",
      outgoing: "values.paymentDirection.outgoing",
    },
    purpose: {
      registration_fee: "values.paymentPurpose.registrationFee",
      token: "values.paymentPurpose.token",
      booking_amount: "values.paymentPurpose.bookingAmount",
      installment: "values.paymentPurpose.installment",
      transfer_fee: "values.paymentPurpose.transferFee",
      late_fee: "values.paymentPurpose.lateFee",
      refund: "values.paymentPurpose.refund",
      other: "values.paymentPurpose.other",
    },
    mode: {
      cash: "values.paymentMode.cash",
    },
    status: {
      cleared: "values.paymentStatus.cleared",
      pending: "values.paymentStatus.pending",
      bounced: "values.paymentStatus.bounced",
    },
  },
  hold: {
    kind: {
      manual: "values.holdKind.manual",
      launch_selection: "values.holdKind.launchSelection",
    },
    status: {
      active: "values.holdStatus.active",
      converted: "values.holdStatus.converted",
      released: "values.holdStatus.released",
      expired: "values.holdStatus.expired",
    },
    release_reason: {
      buyer_changed_mind: "values.holdReleaseReason.buyerChangedMind",
      no_cash: "values.holdReleaseReason.noCash",
      entered_by_mistake: "values.holdReleaseReason.enteredByMistake",
      other: "values.holdReleaseReason.other",
      released_by_customer: "values.holdReleaseReason.releasedByCustomer",
    },
  },
  site: {
    status: {
      draft: "values.siteStatus.draft",
      pre_launch: "values.siteStatus.preLaunch",
      launched: "values.siteStatus.launched",
      sold_out: "values.siteStatus.soldOut",
      closed: "values.siteStatus.closed",
    },
  },
  site_approval: {},
  site_owner: {},
  request: {
    type: { reserved_plot_booking: "values.requestType.reservedPlotBooking" },
    status: {
      open: "values.requestStatus.open",
      approved: "values.requestStatus.approved",
      rejected: "values.requestStatus.rejected",
      withdrawn: "values.requestStatus.withdrawn",
    },
    close_reason: {
      another_approved: "values.requestCloseReason.anotherApproved",
      plot_changed: "values.requestCloseReason.plotChanged",
    },
  },
  broker_allocation: {
    end_reason: {
      removed: "values.allocationEndReason.removed",
      replaced: "values.allocationEndReason.replaced",
      expired: "values.allocationEndReason.expired",
      broker_left: "values.allocationEndReason.brokerLeft",
      plot_removed: "values.allocationEndReason.plotRemoved",
    },
  },
};

/** The entry for `name` in a map, or undefined: a lookup that never builds a message key from a string. */
export function entryIn<Value>(
  map: Readonly<Record<string, Value>> | undefined,
  name: string | null | undefined,
): Value | undefined {
  return map && name != null && Object.hasOwn(map, name) ? map[name] : undefined;
}
