import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createTestClient, testSiteCode } from "./test/database";
import {
  allocateTestPayment,
  giveTestPlan,
  inTestTransaction,
  publishTestPriceList,
  testBookingPriceColumns,
} from "./test/prices";

// Hand written in the core migration (spec 0003). Prisma's diff ignores them, so a rebuilt or
// squashed migration history would lose them silently; this list is the guard (AC-15).
const EXPECTED_CHECKS = [
  "tenant_name_not_blank",
  "plot_area_positive",
  "plot_width_positive",
  "plot_depth_positive",
  "plot_road_width_positive",
  "plot_reserved_has_reason",
  "plot_blocked_has_reason",
  "plot_status_before_block_not_blocked",
  "customer_mobile_india",
  "booking_total_positive",
  "booking_discount_not_negative",
  "booking_total_matches_list_price",
  "payment_amount_positive",
  "payment_reversal_has_reason",
  "payment_receipt_required",
  "payment_refund_outgoing",
  "number_sequence_next_value_positive",
];

// booking_schedule_consistent joined in the payment_plans migration (spec 0011), the refund triggers in plot_holds
// (spec 0016).
const EXPECTED_PAYMENT_TRIGGERS = [
  "booking_schedule_consistent",
  // Spec 0018.
  "launch_registration_fees_match",
  "payment_immutable",
  "payment_refund_target",
  "payment_refund_unallocated",
  "payment_reversal_matches",
];

// Hand written in the access_control migration (spec 0004), guarded the same way.
const EXPECTED_ACCESS_CHECKS = ["tenant_member_no_accountant"];

const EXPECTED_ACCESS_TRIGGERS = [
  "session.session_access_changed",
  "site.site_access_changed",
  "site_member.site_member_access_changed",
  "tenant.tenant_access_changed",
  "tenant_member.tenant_member_access_changed",
  "tenant_member.tenant_member_keep_last_builder_admin",
  "user.user_access_changed",
];

// Hand written in the audit_trail migration (spec 0006), guarded the same way.
const EXPECTED_AUDIT_FUNCTIONS = [
  "audit_content_hash",
  "audit_context",
  "audit_event_immutable",
  "audit_insert_entry",
  "audit_record_denial",
  "audit_record_event",
  "audit_row_change",
  "stamp_actor",
];

/** The denial cap's partial indexes (audit_denial_cap migration, spec 0006, AC-14). */
const EXPECTED_AUDIT_INDEXES = ["audit_event_denied_actor_idx", "audit_event_denied_outside_idx"];

// Hand written in the plot_booking_loop migration (spec 0005, AC-19), guarded the same way.
const EXPECTED_BOOKING_LOOP_CHECKS = [
  "site_code_format",
  "hold_token_nonnegative",
  "hold_ended_matches_status",
  "hold_release_reason_matches",
  "hold_other_needs_note",
  "hold_booking_matches",
];

const EXPECTED_BOOKING_LOOP_TRIGGERS = ["site.site_code_frozen"];

/** Indexes whose names the code and the tests rely on (Prisma keeps their shape; this keeps their names). */
const EXPECTED_BOOKING_LOOP_INDEXES = ["hold_active_plot_key", "site_tenant_code_key"];

// Hand written in the map_editor migration (spec 0007, AC-26), guarded the same way.
const EXPECTED_MAP_EDITOR_CHECKS = [
  "layout_map_version_positive",
  "layout_map_scale_positive",
  "layout_map_canvas_positive",
  "layout_map_north_range",
  "layout_map_ready_complete",
  "layout_map_failed_reason",
  "layout_map_published_complete",
  "layout_map_archived_at",
  "layout_map_discarded_at",
  "map_draft_lock_complete",
  "map_draft_revision_not_negative",
  "map_shape_plot_link",
  "map_shape_label_length",
  "map_shape_polygon_array",
];

const EXPECTED_MAP_EDITOR_TRIGGERS = [
  "layout_map.layout_map_flow",
  "map_draft.map_draft_parent_draft",
  "map_shape.map_shape_immutable",
];

const EXPECTED_MAP_EDITOR_INDEXES = ["layout_map_one_draft", "layout_map_one_published"];

// Hand written in the plan_detection migration (spec 0008, AC-28): one CHECK, and layout_map_flow replaced.
const EXPECTED_PLAN_DETECTION_CHECKS = ["layout_map_detecting_complete"];

// Hand written in the data_model_guards migration (spec 0003, review of 2026-11-22): one CHECK, the
// booking trigger, and payment_immutable replaced.
const EXPECTED_DATA_MODEL_GUARD_CHECKS = ["payment_cash_cleared"];

// booking_priced joined in the price_list migration (spec 0010); booking_has_plan and
// booking_schedule_consistent in the payment_plans migration (spec 0011).
const EXPECTED_BOOKING_TRIGGERS = [
  "booking_has_plan",
  "booking_immutable",
  "booking_priced",
  "booking_schedule_consistent",
];

// The map_viewer migration (spec 0009, AC-21): the same tenant preview key and the stored_file key it
// points at (Prisma keeps their shape; this keeps their names), one hand written CHECK, and
// layout_map_flow replaced.
const EXPECTED_MAP_VIEWER_KEYS = ["layout_map_preview_file_fk"];
const EXPECTED_MAP_VIEWER_INDEXES = ["stored_file_tenant_id_id_key"];
const EXPECTED_MAP_VIEWER_CHECKS = ["layout_map_preview_needs_background"];

// The price_list migration (spec 0010, AC-17): the table's keys, checks, and triggers, the hold and
// booking price keys and triggers, and booking_immutable replaced.
const EXPECTED_PRICE_LIST_CHECKS = [
  "booking_discount_reason",
  "price_list_base_rate_positive",
  "price_list_charges_array",
  "price_list_discarded_stamped",
  "price_list_effective_after_publish",
  "price_list_note_length",
  "price_list_premiums_array",
  "price_list_published_complete",
  "price_list_withdrawn_stamped",
];
const EXPECTED_PRICE_LIST_KEYS = [
  "booking_price_list_fk",
  "hold_price_list_fk",
  "price_list_tenant_id_based_on_id_fkey",
  "price_list_tenant_id_site_id_fkey",
];
const EXPECTED_PRICE_LIST_INDEXES = [
  "price_list_one_draft",
  "price_list_published_effective_key",
  "price_list_site_id_status_effective_from_idx",
  "price_list_site_id_version_key",
  "price_list_tenant_id_id_key",
  "price_list_tenant_id_site_id_id_key",
];
const EXPECTED_PRICE_LIST_TRIGGERS = [
  "booking.booking_priced",
  "hold.hold_price_list_fill",
  "hold.hold_price_list_frozen",
  "price_list.price_list_flow",
];

// The payment_plans migration (spec 0011, AC-16): the five tables' checks, keys, indexes, and triggers, and the
// three deferred constraint triggers that check every booking at commit.
const EXPECTED_PAYMENT_PLAN_CHECKS = [
  "booking_plan_discount_nonnegative",
  "booking_plan_reason",
  "booking_plan_replaced_at",
  "booking_plan_source_matches",
  "installment_amount_positive",
  "installment_closed_shape",
  "installment_dated_or_staged",
  "installment_ended_shape",
  "installment_label_kind",
  "installment_number_kind",
  "installment_paid_range",
  "installment_stage_pair",
  "installment_status_matches_paid",
  "installment_superseded_empty",
  "payment_allocation_amount_positive",
  "payment_allocation_kind_shape",
  "payment_plan_default_live",
  "payment_plan_version_positive",
  "site_milestone_reached_by",
  "site_milestone_reason_length",
];
const EXPECTED_PAYMENT_PLAN_INDEXES = [
  "booking_plan_one_current",
  "booking_tenant_site_id_key",
  "installment_dues_idx",
  "installment_milestone_live_idx",
  "payment_allocation_payment_installment_key",
  "payment_plan_name_key",
  "payment_plan_one_default",
  "site_milestone_name_key",
];
const EXPECTED_PAYMENT_PLAN_TRIGGERS = [
  "booking.booking_has_plan",
  "booking.booking_schedule_consistent",
  "booking_plan.booking_plan_frozen",
  "booking_plan.booking_schedule_consistent",
  "installment.booking_schedule_consistent",
  "installment.installment_frozen",
  "installment.installment_paid_matches",
  "payment.booking_schedule_consistent",
  "payment_allocation.installment_paid_matches",
  "payment_allocation.payment_allocation_guard",
  "payment_allocation.payment_allocation_immutable",
  "payment_plan.payment_plan_type_frozen",
];
/** The constraint triggers checked at commit, so a transaction may write a booking's rows in any order. */
const EXPECTED_DEFERRED_TRIGGERS = EXPECTED_PAYMENT_PLAN_TRIGGERS.filter((name) =>
  /\.(booking_has_plan|booking_schedule_consistent|installment_paid_matches)$/.test(name),
);

// The site_profile migration (spec 0012, AC-22): the site's new checks and slug trigger, both new tables' checks,
// keys, and triggers, the plot trigger that reopens a Sold out site, and the owner shares total checked at commit.
const EXPECTED_SITE_PROFILE_CHECKS = [
  "site_address_pin_format",
  "site_address_state_format",
  "site_approval_dates",
  "site_approval_label_rule",
  "site_location_pair",
  "site_location_range",
  "site_owner_share_range",
  "site_total_area_positive",
];
const EXPECTED_SITE_PROFILE_INDEXES = [
  "site_approval_kind_key",
  "site_approval_label_key",
  "site_approval_tenant_id_id_key",
  "site_owner_tenant_id_id_key",
  "site_owner_user_id_idx",
  "site_owner_user_key",
];
const EXPECTED_SITE_PROFILE_KEYS = [
  "site_approval_tenant_id_site_id_fkey",
  "site_owner_tenant_id_site_id_fkey",
  "site_owner_user_id_fkey",
];
const EXPECTED_SITE_PROFILE_TRIGGERS = [
  "plot.site_reopen_on_free_plot",
  "site.site_slug_frozen",
  "site_owner.site_owner_shares_total",
];
const EXPECTED_SITE_PROFILE_DEFERRED = ["site_owner.site_owner_shares_total"];

// The reserved_owner_share migration (spec 0014): the plot, hold, and request checks, the owner keys on plot, booking,
// and request (with the site_owner key they target), and the one open request per buyer per plot.
const EXPECTED_RESERVED_CHECKS = [
  "hold_restore_status",
  "plot_reserved_note_length",
  "plot_set_aside_fields",
  "request_approved_has_hold",
  "request_close_reason_system",
  "request_decided_matches_status",
  "request_decision_note_length",
  "request_note_length",
  "request_reject_reason",
  "request_reserved_plot_shape",
];
const EXPECTED_RESERVED_KEYS = ["booking_site_owner_fk", "plot_site_owner_fk", "request_site_owner_fk"];
const EXPECTED_RESERVED_INDEXES = [
  "request_open_plot_buyer_key",
  "request_tenant_id_hold_id_key",
  "site_owner_tenant_site_id_key",
];

// The broker_allocation migration (spec 0015): the end fields check, the live partial indexes, the deferred one mode
// trigger, and the membership and plot removal ends.
const EXPECTED_ALLOCATION_CHECKS = ["broker_allocation_end_fields"];
const EXPECTED_ALLOCATION_KEYS = [
  "broker_allocation_broker_id_fkey",
  "broker_allocation_ended_by_fkey",
  "broker_allocation_tenant_id_site_id_fkey",
  "broker_allocation_tenant_id_site_id_plot_id_fkey",
];
const EXPECTED_ALLOCATION_INDEXES = [
  "broker_allocation_live_unique",
  "broker_allocation_plot_live",
  "broker_allocation_site_broker_live",
  "broker_allocation_tenant_id_id_key",
];
const EXPECTED_ALLOCATION_TRIGGERS = [
  "broker_allocation.broker_allocation_one_mode",
  "plot.plot_end_allocations",
  "site_member.site_member_end_allocations",
];
const EXPECTED_ALLOCATION_DEFERRED = ["broker_allocation.broker_allocation_one_mode"];

// The plot_holds migration (spec 0016, AC-14): the site hold rules, the token and refund payment rules, the extension
// ledger, the hold keys and indexes, the active hold deadline, and the two refund checks deferred to commit.
const EXPECTED_HOLDS_CHECKS = [
  "hold_active_has_expiry",
  "hold_extension_later",
  "hold_extension_note",
  "payment_hold_is_token",
  "payment_refund_target_shape",
  "site_broker_hold_cap_range",
  "site_hold_minutes_range",
  "site_token_amount",
  "site_token_hold_minutes_range",
  "site_token_hold_not_shorter",
];
const EXPECTED_HOLDS_KEYS = [
  "hold_extension_tenant_id_fkey",
  "hold_extension_tenant_id_site_id_fkey",
  "hold_extension_tenant_id_site_id_hold_id_fkey",
  "payment_hold_fk",
  "payment_refunds_payment_fk",
];
const EXPECTED_HOLDS_INDEXES = [
  "hold_active_broker_idx",
  "hold_active_expiry_idx",
  "hold_extension_hold_id_created_at_idx",
  "hold_extension_tenant_id_id_key",
  "hold_tenant_site_customer_id_key",
  "hold_tenant_site_id_key",
  "payment_hold_token_key",
  "payment_refunds_payment_key",
  "payment_site_token_idx",
];
const EXPECTED_HOLDS_TRIGGERS = [
  "hold_extension.hold_extension_immutable",
  "payment.payment_refund_target",
  "payment.payment_refund_unallocated",
  "payment_allocation.payment_allocation_unrefunded",
];
const EXPECTED_HOLDS_DEFERRED = [
  "payment.payment_refund_unallocated",
  "payment_allocation.payment_allocation_unrefunded",
];

// The kyc migration (spec 0017): the privacy contact, the KYC record's parts and pairs, consent, co applicants and
// nominees, the duplicate and one live row keys, and the nominee totals deferred to commit.
const EXPECTED_KYC_CHECKS = [
  "booking_co_applicant_mobile",
  "booking_co_applicant_name",
  "booking_nominee_mobile",
  "booking_nominee_name",
  "booking_nominee_position",
  "booking_nominee_share",
  "kyc_consent_notice_version",
  "kyc_consent_withdrawal_fields",
  "kyc_data_key_kek_id",
  "kyc_record_aadhaar_index",
  "kyc_record_aadhaar_last4",
  "kyc_record_aadhaar_parts",
  "kyc_record_buyer_link",
  "kyc_record_occupation",
  "kyc_record_pan_index",
  "kyc_record_pan_last4",
  "kyc_record_pan_or_form60",
  "kyc_record_pan_parts",
  "kyc_record_verified_pair",
  "kyc_record_version_not_negative",
  "tenant_privacy_contact_complete",
  "tenant_privacy_contact_mobile",
];
const EXPECTED_KYC_KEYS = [
  "booking_co_applicant_tenant_id_kyc_record_id_fkey",
  "booking_co_applicant_tenant_id_site_id_booking_id_fkey",
  "booking_nominee_tenant_id_site_id_booking_id_fkey",
  "kyc_consent_tenant_id_kyc_record_id_fkey",
  "kyc_data_key_tenant_id_kyc_record_id_fkey",
  "kyc_document_tenant_id_kyc_record_id_fkey",
  "kyc_document_tenant_id_stored_file_id_fkey",
  "kyc_record_tenant_id_customer_id_fkey",
];
const EXPECTED_KYC_INDEXES = [
  "booking_co_applicant_kyc_record_key",
  "booking_co_applicant_live_key",
  "kyc_consent_active_key",
  "kyc_document_kyc_record_id_type_key",
  "kyc_document_tenant_id_stored_file_id_key",
  "kyc_record_buyer_aadhaar_key",
  "kyc_record_buyer_pan_key",
  "kyc_record_customer_key",
];
const EXPECTED_KYC_TRIGGERS = [
  "booking_co_applicant.booking_co_applicant_record_kind",
  "booking_nominee.booking_nominee_totals",
  "kyc_consent.kyc_consent_immutable",
];
const EXPECTED_KYC_DEFERRED = ["booking_nominee.booking_nominee_totals"];

/**
 * The kyc_record columns its audit trigger leaves out on purpose (AC-17): a last 4 or a fingerprint in the permanent
 * trail would outlive the erasure of the person's data key. Every other column is listed.
 */
const KYC_RECORD_NOT_AUDITED_COLUMNS = ["aadhaar_index", "aadhaar_last4", "pan_index", "pan_last4"];

// The pre_registration migration (spec 0018): the launch and its registrations, the fee shape on payment, the launch
// flow, the frozen fee and registration, and the fees checked against selections at commit.
const EXPECTED_LAUNCH_CHECKS = [
  "launch_cancel_reason_length",
  "launch_cancelled_stamped",
  "launch_closed_stamped",
  "launch_fee_whole_rupees",
  "launch_max_selections_range",
  "launch_office_mobile_format",
  "launch_published_complete",
  "launch_registration_pass_token_format",
  "launch_registration_selections",
  "launch_times_order",
  "launch_venue_length",
  "payment_registration_fee_shape",
];
const EXPECTED_LAUNCH_KEYS = [
  "launch_registration_tenant_id_customer_id_fkey",
  "launch_registration_tenant_id_site_id_launch_id_fkey",
  "launch_tenant_id_site_id_fkey",
  "payment_launch_registration_fk",
];
const EXPECTED_LAUNCH_INDEXES = [
  "launch_registration_launch_id_customer_id_key",
  "launch_registration_launch_id_number_key",
  "launch_registration_pass_token_key",
  "launch_registration_tenant_id_site_id_customer_id_id_key",
  "launch_site_live_key",
  "payment_launch_registration_idx",
];
const EXPECTED_LAUNCH_TRIGGERS = [
  "launch.launch_fee_frozen",
  "launch.launch_flow",
  "launch_registration.launch_registration_fees_match",
  "launch_registration.launch_registration_frozen",
  "payment.launch_registration_fees_match",
];
const EXPECTED_LAUNCH_DEFERRED = [
  "launch_registration.launch_registration_fees_match",
  "payment.launch_registration_fees_match",
];

/** The launch_registration column its audit trigger leaves out on purpose (AC-14): the pass code. */
const LAUNCH_REGISTRATION_NOT_AUDITED_COLUMNS = ["pass_token"];

/** Tables with a `<table>_audit` trigger. Every later domain table joins this list. */
const AUDITED_TABLES = [
  "booking",
  "booking_co_applicant",
  "booking_nominee",
  "booking_plan",
  "broker_allocation",
  "customer",
  "hold",
  "hold_extension",
  "installment",
  "kyc_consent",
  "kyc_document",
  "kyc_record",
  "launch",
  "launch_registration",
  "layout_map",
  "payment",
  "payment_allocation",
  "payment_plan",
  "plot",
  "price_list",
  "request",
  "site",
  "site_approval",
  "site_member",
  "site_milestone",
  "site_owner",
  "stored_file",
  "tenant",
  "tenant_member",
];

/** Audited tables with created_by and updated_by, so also a `<table>_stamp_actor` trigger. */
const STAMPED_TABLES = AUDITED_TABLES.filter((table) => table !== "stored_file");

/** Every table in public is audited or named here (AC-4). `user` is audited for is_super_admin only. */
const NOT_AUDITED = [
  "number_sequence",
  "session",
  "account",
  "verification",
  "audit_event",
  "audit_export_mark",
  "audit_export_state",
  // Spec 0007: the working copy of a draft, and shapes written once inside the audited publish.
  "map_draft",
  "map_shape",
  // Spec 0017: wrapped keys must be deletable for erasure, and an audit copy of one would outlive the delete.
  "kyc_data_key",
  "_prisma_migrations",
];

const EXPECTED_AUDIT_TRIGGERS = [
  "audit_event.audit_event_immutable",
  "audit_event.audit_event_no_truncate",
  "user.user_super_admin_audit",
  ...AUDITED_TABLES.map((table) => `${table}.${table}_audit`),
  ...STAMPED_TABLES.map((table) => `${table}.${table}_stamp_actor`),
].toSorted();

const db = createTestClient({ poolMax: 2 });

// The rules below are the database's own, so they are exercised with raw SQL through `pg`,
// which reports the exact SQLSTATE and constraint name of each rejection. As the owner login
// (spec 0006): the app login may not delete a payment at all, so its trigger would never be reached.
const pool = new pg.Pool({ connectionString: inject("ownerDatabaseUrl"), max: 4 });

afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});

describe("core migration", () => {
  it("keeps every hand written CHECK constraint", async () => {
    const rows = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace`;
    const present = new Set(rows.map((row) => row.name));
    expect(EXPECTED_CHECKS.filter((name) => !present.has(name))).toEqual([]);
  });

  it("keeps both payment triggers", async () => {
    const rows = await db.$queryRaw<{ name: string }[]>`
      SELECT tgname AS name FROM pg_trigger
      WHERE NOT tgisinternal AND tgrelid = 'payment'::regclass`;
    const names = rows.map((row) => row.name).filter((name) => !EXPECTED_AUDIT_TRIGGERS.includes(`payment.${name}`));
    expect(names.toSorted()).toEqual(EXPECTED_PAYMENT_TRIGGERS);
  });
});

describe("map_viewer migration (spec 0009, AC-21)", () => {
  it("keeps the preview key, its stored_file key, the preview CHECK, and the replaced layout_map_flow", async () => {
    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_MAP_VIEWER_KEYS})`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_MAP_VIEWER_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_MAP_VIEWER_INDEXES})`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_MAP_VIEWER_INDEXES);

    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_MAP_VIEWER_CHECKS})`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_MAP_VIEWER_CHECKS);

    const [flow] = await db.$queryRaw<
      { source: string }[]
    >`SELECT prosrc AS source FROM pg_proc WHERE proname = 'layout_map_flow'`;
    expect(flow?.source).toContain(
      `NEW."preview_file_id" IS DISTINCT FROM OLD."preview_file_id" AND OLD."preview_file_id" IS NOT NULL`,
    );
    // Spec 0008's rules stay in the replaced function.
    expect(flow?.source).toContain(`NEW."detection" IS DISTINCT FROM OLD."detection"`);
  });
});

describe("price_list migration (spec 0010, AC-17)", () => {
  it("keeps every check, key, index, and trigger, and the replaced booking_immutable", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_PRICE_LIST_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_PRICE_LIST_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_PRICE_LIST_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_PRICE_LIST_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_PRICE_LIST_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_PRICE_LIST_INDEXES);

    const triggers = await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_PRICE_LIST_TRIGGERS})
      ORDER BY 1`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_PRICE_LIST_TRIGGERS);

    const [immutable] = await db.$queryRaw<
      { source: string }[]
    >`SELECT prosrc AS source FROM pg_proc WHERE proname = 'booking_immutable'`;
    expect(immutable?.source).toContain(`'price_snapshot', 'price_list_id', 'discount_reason'`);
  });
});

describe("payment_plans migration (spec 0011, AC-16)", () => {
  it("keeps every check, index, and trigger, with the three constraint triggers deferred", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_PAYMENT_PLAN_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_PAYMENT_PLAN_CHECKS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_PAYMENT_PLAN_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_PAYMENT_PLAN_INDEXES);

    const triggers = await db.$queryRaw<{ name: string; deferred: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgdeferrable AND t.tginitdeferred AS deferred FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_PAYMENT_PLAN_TRIGGERS})
      ORDER BY 1`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_PAYMENT_PLAN_TRIGGERS);
    expect(triggers.filter((row) => row.deferred).map((row) => row.name)).toEqual(EXPECTED_DEFERRED_TRIGGERS);
  });
});

describe("site_profile migration (spec 0012, AC-22)", () => {
  it("keeps every check, key, index, and trigger, with the owner shares total deferred", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_SITE_PROFILE_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_SITE_PROFILE_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_SITE_PROFILE_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_SITE_PROFILE_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_SITE_PROFILE_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_SITE_PROFILE_INDEXES);

    const triggers = await db.$queryRaw<{ name: string; deferred: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgdeferrable AND t.tginitdeferred AS deferred FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_SITE_PROFILE_TRIGGERS})
      ORDER BY 1`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_SITE_PROFILE_TRIGGERS);
    expect(triggers.filter((row) => row.deferred).map((row) => row.name)).toEqual(EXPECTED_SITE_PROFILE_DEFERRED);
  });

  it("moved the address and RERA number out of site and dropped the old columns", async () => {
    const columns = await db.$queryRaw<{ name: string; nullable: string }[]>`
      SELECT column_name AS name, is_nullable AS nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site'
        AND column_name IN ('address', 'rera_number', 'approvals', 'address_line', 'status_changed_at')
      ORDER BY column_name`;
    expect(columns).toEqual([
      { name: "address_line", nullable: "YES" },
      { name: "status_changed_at", nullable: "NO" },
    ]);
  });
});

describe("reserved_owner_share migration (spec 0014)", () => {
  it("keeps every check, key, and index", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_RESERVED_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_RESERVED_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_RESERVED_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_RESERVED_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_RESERVED_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_RESERVED_INDEXES);
  });
});

describe("broker_allocation migration (spec 0015)", () => {
  it("keeps every check, key, index, and trigger, with the one mode check deferred", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_ALLOCATION_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_ALLOCATION_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_ALLOCATION_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_ALLOCATION_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_ALLOCATION_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_ALLOCATION_INDEXES);

    const triggers = await db.$queryRaw<{ name: string; deferred: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgdeferrable AND t.tginitdeferred AS deferred FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_ALLOCATION_TRIGGERS})
      ORDER BY 1`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_ALLOCATION_TRIGGERS);
    expect(triggers.filter((row) => row.deferred).map((row) => row.name)).toEqual(EXPECTED_ALLOCATION_DEFERRED);
  });
});

describe("plot_holds migration (spec 0016, AC-14)", () => {
  it("keeps every check, key, index, and trigger, the refund checks deferred, and the widened allocation guard", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_HOLDS_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_HOLDS_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_HOLDS_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_HOLDS_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_HOLDS_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_HOLDS_INDEXES);

    const triggers = await db.$queryRaw<{ name: string; deferred: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgdeferrable AND t.tginitdeferred AS deferred FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_HOLDS_TRIGGERS})
      ORDER BY (c.relname || '.' || t.tgname) COLLATE "C"`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_HOLDS_TRIGGERS);
    expect(triggers.filter((row) => row.deferred).map((row) => row.name)).toEqual(EXPECTED_HOLDS_DEFERRED);

    const [guard] = await db.$queryRaw<
      { source: string }[]
    >`SELECT prosrc AS source FROM pg_proc WHERE proname = 'payment_allocation_guard'`;
    expect(guard?.source).toContain(`paid."purpose" = 'token' AND paid."hold_id" IS NOT NULL`);
  });
});

describe("kyc migration (spec 0017)", () => {
  it("keeps every check, key, index, and trigger, and the nominee totals deferred to commit", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_KYC_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_KYC_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_KYC_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_KYC_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_KYC_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_KYC_INDEXES);

    const triggers = await db.$queryRaw<{ name: string; deferred: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgdeferrable AND t.tginitdeferred AS deferred FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_KYC_TRIGGERS})
      ORDER BY (c.relname || '.' || t.tgname) COLLATE "C"`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_KYC_TRIGGERS);
    expect(triggers.filter((row) => row.deferred).map((row) => row.name)).toEqual(EXPECTED_KYC_DEFERRED);
  });

  it("lets the app login delete KYC photo rows but never a data key (erasure is #42's)", async () => {
    const [grants] = await db.$queryRaw<{ document: boolean; dataKey: boolean; dataKeyWrite: boolean }[]>`
      SELECT has_table_privilege('site_saathi_app', 'kyc_document', 'DELETE') AS document,
        has_table_privilege('site_saathi_app', 'kyc_data_key', 'DELETE') AS "dataKey",
        has_table_privilege('site_saathi_app', 'kyc_data_key', 'SELECT, INSERT, UPDATE') AS "dataKeyWrite"`;
    expect(grants).toEqual({ document: true, dataKey: false, dataKeyWrite: true });
  });

  it("audits kyc_record through a column list naming every column but the last 4 characters and fingerprints (AC-17)", async () => {
    const [trigger] = await db.$queryRaw<{ definition: string }[]>`
      SELECT pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
      WHERE t.tgrelid = 'kyc_record'::regclass AND t.tgname = 'kyc_record_audit'`;
    const listed = /audit_row_change\((.*)\)$/.exec(trigger?.definition ?? "")?.[1] ?? "";
    const audited = [...listed.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]!);

    const columns = await db.$queryRaw<{ name: string }[]>`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'kyc_record'`;
    // A new column must join the list, or be named here as left out on purpose.
    expect(audited.toSorted()).toEqual(
      columns
        .map((row) => row.name)
        .filter((name) => !KYC_RECORD_NOT_AUDITED_COLUMNS.includes(name))
        .toSorted(),
    );
    expect(audited.filter((name) => KYC_RECORD_NOT_AUDITED_COLUMNS.includes(name))).toEqual([]);
  });
});

describe("pre_registration migration (spec 0018)", () => {
  it("keeps every check, key, index, and trigger, and the fees match deferred to commit", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_LAUNCH_CHECKS})
      ORDER BY conname`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_LAUNCH_CHECKS);

    const keys = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_LAUNCH_KEYS})
      ORDER BY conname`;
    expect(keys.map((row) => row.name)).toEqual(EXPECTED_LAUNCH_KEYS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_LAUNCH_INDEXES}) ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual(EXPECTED_LAUNCH_INDEXES);

    const triggers = await db.$queryRaw<{ name: string; deferred: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name, t.tgdeferrable AND t.tginitdeferred AS deferred FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname || '.' || t.tgname = ANY(${EXPECTED_LAUNCH_TRIGGERS})
      ORDER BY (c.relname || '.' || t.tgname) COLLATE "C"`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_LAUNCH_TRIGGERS);
    expect(triggers.filter((row) => row.deferred).map((row) => row.name)).toEqual(EXPECTED_LAUNCH_DEFERRED);
  });

  it("audits launch_registration through a column list naming every column but the pass code (AC-14)", async () => {
    const [trigger] = await db.$queryRaw<{ definition: string }[]>`
      SELECT pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
      WHERE t.tgrelid = 'launch_registration'::regclass AND t.tgname = 'launch_registration_audit'`;
    const listed = /audit_row_change\((.*)\)$/.exec(trigger?.definition ?? "")?.[1] ?? "";
    const audited = [...listed.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1]!);

    const columns = await db.$queryRaw<{ name: string }[]>`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'launch_registration'`;
    // A new column must join the list, or be named here as left out on purpose.
    expect(audited.toSorted()).toEqual(
      columns
        .map((row) => row.name)
        .filter((name) => !LAUNCH_REGISTRATION_NOT_AUDITED_COLUMNS.includes(name))
        .toSorted(),
    );
    expect(audited).not.toContain("pass_token");
  });
});

describe("data_model_guards migration (spec 0003, review of 2026-11-22)", () => {
  it("keeps payment_cash_cleared, the booking trigger, and the replaced payment_immutable", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_DATA_MODEL_GUARD_CHECKS})`;
    expect(checks.map((row) => row.name)).toEqual(EXPECTED_DATA_MODEL_GUARD_CHECKS);

    const triggers = await db.$queryRaw<{ name: string }[]>`
      SELECT tgname AS name FROM pg_trigger
      WHERE NOT tgisinternal AND tgrelid = 'booking'::regclass`;
    const names = triggers
      .map((row) => row.name)
      .filter((name) => !EXPECTED_AUDIT_TRIGGERS.includes(`booking.${name}`));
    expect(names.toSorted()).toEqual(EXPECTED_BOOKING_TRIGGERS);

    const [immutable] = await db.$queryRaw<
      { source: string }[]
    >`SELECT prosrc AS source FROM pg_proc WHERE proname = 'payment_immutable'`;
    expect(immutable?.source).toContain(`OLD."status" = 'pending' AND NEW."status" IN ('cleared', 'bounced')`);
  });
});

describe("access control migration", () => {
  it("keeps the tenant_member_no_accountant CHECK", async () => {
    const rows = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace`;
    const present = new Set(rows.map((row) => row.name));
    expect(EXPECTED_ACCESS_CHECKS.filter((name) => !present.has(name))).toEqual([]);
  });

  it("keeps the last builder admin guard and every access_changed trigger", async () => {
    const rows = await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname IN ('session', 'site', 'site_member', 'tenant', 'tenant_member', 'user')`;
    const names = rows
      .map((row) => row.name)
      .filter(
        (name) =>
          !EXPECTED_AUDIT_TRIGGERS.includes(name) &&
          !EXPECTED_BOOKING_LOOP_TRIGGERS.includes(name) &&
          !EXPECTED_SITE_PROFILE_TRIGGERS.includes(name) &&
          !EXPECTED_ALLOCATION_TRIGGERS.includes(name),
      );
    expect(names.toSorted()).toEqual(EXPECTED_ACCESS_TRIGGERS);
  });
});

describe("audit_trail migration (spec 0006)", () => {
  it("keeps every audit function, each running as the owner with a fixed search_path", async () => {
    const rows = await db.$queryRaw<{ name: string; definer: boolean; owner: string; config: string[] | null }[]>`
      SELECT p.proname AS name, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig AS config
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY(${EXPECTED_AUDIT_FUNCTIONS})`;
    expect(rows.map((row) => row.name).toSorted()).toEqual(EXPECTED_AUDIT_FUNCTIONS);
    for (const row of rows) {
      // The denial cap waits at most 250 ms for its per user lock (AC-14).
      const config =
        row.name === "audit_record_denial"
          ? ["search_path=public, pg_temp", "lock_timeout=250ms"]
          : ["search_path=public, pg_temp"];
      expect(row).toMatchObject({ definer: true, owner: "site_saathi_owner", config });
    }
  });

  it("keeps the denial cap's partial indexes (AC-14)", async () => {
    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_AUDIT_INDEXES})`;
    expect(indexes.map((row) => row.name).toSorted()).toEqual(EXPECTED_AUDIT_INDEXES);
  });

  it("keeps every audit and stamp trigger", async () => {
    const rows = await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
        AND (right(t.tgname, 6) = '_audit' OR right(t.tgname, 12) = '_stamp_actor' OR c.relname = 'audit_event')`;
    expect(rows.map((row) => row.name).toSorted()).toEqual(EXPECTED_AUDIT_TRIGGERS);
  });

  it("audits every table in public, or names it as excluded (AC-4)", async () => {
    // tgtype 29 is FOR EACH ROW (1) + INSERT (4) + DELETE (8) + UPDATE (16), with no BEFORE bit: AFTER.
    const rows = await db.$queryRaw<{ table: string; audited: boolean }[]>`
      SELECT c.relname AS table,
        EXISTS (
          SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.oid AND t.tgname = c.relname || '_audit' AND t.tgtype = 29
            AND p.proname = 'audit_row_change' AND t.tgenabled = 'O'
        ) AS audited
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`;
    const uncovered = rows
      .filter((row) => !row.audited && row.table !== "user" && !NOT_AUDITED.includes(row.table))
      .map((row) => row.table);
    expect(uncovered).toEqual([]);
    expect(
      rows
        .filter((row) => row.audited)
        .map((row) => row.table)
        .toSorted(),
    ).toEqual(AUDITED_TABLES);
  });

  it("audits user only on an is_super_admin change, through the same function", async () => {
    const [trigger] = await db.$queryRaw<{ definition: string }[]>`
      SELECT pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
      WHERE t.tgrelid = '"user"'::regclass AND t.tgname = 'user_super_admin_audit'`;
    expect(trigger?.definition).toContain("AFTER UPDATE OF is_super_admin");
    expect(trigger?.definition).toContain("WHEN ((old.is_super_admin IS DISTINCT FROM new.is_super_admin))");
    expect(trigger?.definition).toContain("audit_row_change('is_super_admin')");
  });

  it("runs each table's BEFORE triggers in the pinned order, the actor stamp last (AC-6)", async () => {
    // tgtype bits: FOR EACH ROW (1) and BEFORE (2).
    const rows = await db.$queryRaw<{ table: string; name: string }[]>`
      SELECT c.relname AS table, t.tgname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace AND t.tgtype & 3 = 3
      ORDER BY c.relname, t.tgname`;
    const before = (table: string) => rows.filter((row) => row.table === table).map((row) => row.name);
    expect(before("payment")).toEqual([
      "payment_immutable",
      "payment_refund_target",
      "payment_reversal_matches",
      "payment_stamp_actor",
    ]);
    expect(before("booking")).toEqual(["booking_immutable", "booking_priced", "booking_stamp_actor"]);
    expect(before("tenant_member")).toEqual(["tenant_member_keep_last_builder_admin", "tenant_member_stamp_actor"]);
    expect(before("site")).toEqual(["site_code_frozen", "site_slug_frozen", "site_stamp_actor"]);
    expect(before("hold")).toEqual(["hold_price_list_fill", "hold_price_list_frozen", "hold_stamp_actor"]);
    expect(before("price_list")).toEqual(["price_list_flow", "price_list_stamp_actor"]);
    expect(before("layout_map")).toEqual(["layout_map_flow", "layout_map_stamp_actor"]);
    expect(before("kyc_consent")).toEqual(["kyc_consent_immutable", "kyc_consent_stamp_actor"]);
    expect(before("booking_co_applicant")).toEqual([
      "booking_co_applicant_record_kind",
      "booking_co_applicant_stamp_actor",
    ]);
    for (const table of STAMPED_TABLES) expect(before(table).at(-1)).toBe(`${table}_stamp_actor`);
  });
});

describe("plot_booking_loop migration (spec 0005, AC-19)", () => {
  it("keeps every hand written CHECK, the site code trigger, and the named indexes", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace`;
    const presentChecks = new Set(checks.map((row) => row.name));
    expect(EXPECTED_BOOKING_LOOP_CHECKS.filter((name) => !presentChecks.has(name))).toEqual([]);

    const triggers = await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname = 'site' AND t.tgname = 'site_code_frozen'`;
    expect(triggers.map((row) => row.name)).toEqual(EXPECTED_BOOKING_LOOP_TRIGGERS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_BOOKING_LOOP_INDEXES})`;
    expect(indexes.map((row) => row.name).toSorted()).toEqual(EXPECTED_BOOKING_LOOP_INDEXES);
  });

  it("requires site.code", async () => {
    const [column] = await db.$queryRaw<{ nullable: string }[]>`
      SELECT is_nullable AS nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site' AND column_name = 'code'`;
    expect(column?.nullable).toBe("NO");
  });
});

type Row = Record<string, unknown>;

async function insert(table: string, row: Row): Promise<Row> {
  const columns = Object.keys(row);
  const placeholders = columns.map((_, index) => `$${index + 1}`);
  const text = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`;
  if (table !== "booking" && table !== "payment") return (await pool.query(text, Object.values(row))).rows[0] as Row;
  // Spec 0011: a booking commits with its plan, and an incoming payment on one with its allocations.
  return inTestTransaction(pool, async (client) => {
    const inserted = (await client.query(text, Object.values(row))).rows[0] as Row;
    if (table === "booking") {
      await giveTestPlan(client, {
        tenantId: inserted.tenant_id as string,
        siteId: inserted.site_id as string,
        bookingId: inserted.id as string,
        totalPaise: BigInt(inserted.total_paise as string),
      });
    } else {
      await allocateTestPayment(client, inserted.id as string);
    }
    return inserted;
  });
}

/** Runs the statement and returns the Postgres error it raised (fails the test if none). */
async function rejection(run: () => Promise<unknown>): Promise<pg.DatabaseError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof pg.DatabaseError) return error;
    throw error;
  }
  throw new Error("expected Postgres to reject the statement, but it succeeded");
}

const insertRejection = (table: string, row: Row) => rejection(() => insert(table, row));
const sqlRejection = (text: string, values: unknown[]) => rejection(() => pool.query(text, values));

/**
 * Two tenants: A with sites A1 and A2, B with site B1. One plot per site, customers in both
 * tenants (B reuses A's first mobile), an active booking on plot A1, and one payment against it.
 */
async function createWorld() {
  const id = () => randomUUID();
  const w = {
    tenantA: id(),
    tenantB: id(),
    siteA1: id(),
    siteA2: id(),
    siteB1: id(),
    plotA1: id(),
    plotA2: id(),
    plotB1: id(),
    customerA1: id(),
    customerA2: id(),
    customerB1: id(),
    bookingA1: id(),
    paymentA1: id(),
  };
  await insert("tenant", { id: w.tenantA, name: `Tenant A ${w.tenantA}` });
  await insert("tenant", { id: w.tenantB, name: `Tenant B ${w.tenantB}` });
  for (const [site, tenant] of [
    [w.siteA1, w.tenantA],
    [w.siteA2, w.tenantA],
    [w.siteB1, w.tenantB],
  ] as const) {
    await insert("site", { id: site, tenant_id: tenant, name: "Site", slug: `site-${site}`, code: testSiteCode() });
  }
  for (const [plot, site, tenant] of [
    [w.plotA1, w.siteA1, w.tenantA],
    [w.plotA2, w.siteA2, w.tenantA],
    [w.plotB1, w.siteB1, w.tenantB],
  ] as const) {
    await insert("plot", { id: plot, tenant_id: tenant, site_id: site, number: "1", sort_order: 1, area_sqft: 480 });
  }
  await insert("customer", { id: w.customerA1, tenant_id: w.tenantA, name: "Asha", mobile: "9876543210" });
  await insert("customer", { id: w.customerA2, tenant_id: w.tenantA, name: "Ravi", mobile: "9876543211" });
  await insert("customer", { id: w.customerB1, tenant_id: w.tenantB, name: "Asha", mobile: "9876543210" });
  const priceLists: Record<string, string> = {};
  for (const [site, tenant] of [
    [w.siteA1, w.tenantA],
    [w.siteA2, w.tenantA],
    [w.siteB1, w.tenantB],
  ] as const) {
    priceLists[site] = (await publishTestPriceList(pool, { tenantId: tenant, siteId: site })).id;
  }
  await insert("booking", {
    id: w.bookingA1,
    tenant_id: w.tenantA,
    site_id: w.siteA1,
    plot_id: w.plotA1,
    customer_id: w.customerA1,
    number: "B-1",
    total_paise: 100_000,
    ...testBookingPriceColumns(priceLists[w.siteA1]!, 100_000n),
    booked_by: "staff",
  });
  await insert("payment", paymentRow(w, { id: w.paymentA1, receipt_number: "R-1" }));
  return { ...w, priceLists };
}

type World = Awaited<ReturnType<typeof createWorld>>;

/** An incoming booking amount on booking A1, with a fresh client_ref and receipt number. */
function paymentRow(w: Pick<World, "tenantA" | "siteA1" | "customerA1" | "bookingA1">, overrides: Row = {}): Row {
  return {
    tenant_id: w.tenantA,
    site_id: w.siteA1,
    customer_id: w.customerA1,
    booking_id: w.bookingA1,
    direction: "incoming",
    purpose: "booking_amount",
    amount_paise: 50_000,
    received_by: "staff",
    receipt_number: `R-${randomUUID()}`,
    client_ref: randomUUID(),
    ...overrides,
  };
}

/** A reversal that exactly voids payment A1 (same everything, opposite direction, with a reason). */
function reversalRow(w: World, overrides: Row = {}): Row {
  return paymentRow(w, {
    direction: "outgoing",
    receipt_number: null,
    reverses_payment_id: w.paymentA1,
    reversal_reason: "typed the wrong amount",
    ...overrides,
  });
}

/** A booking on plot A2 for customer A1, priced with its site's list (booking_priced), as overridden. */
function bookingRow(w: World, overrides: Row = {}): Row {
  const row: Row = {
    tenant_id: w.tenantA,
    site_id: w.siteA2,
    plot_id: w.plotA2,
    customer_id: w.customerA1,
    number: `B-${randomUUID()}`,
    total_paise: 100_000,
    booked_by: "staff",
    ...overrides,
  };
  const total = BigInt(row.total_paise as number);
  return { ...testBookingPriceColumns(w.priceLists[row.site_id as string]!, total), ...row };
}

let w: World;

beforeEach(async () => {
  w = await createWorld();
});

describe("tenant and site isolation (AC-2)", () => {
  it("gives every tenant owned core table a non null tenant_id", async () => {
    const { rows } = await pool.query(`
      SELECT table_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'
        AND table_name IN ('tenant_member','site','site_member','plot','customer','booking','payment','number_sequence')
      ORDER BY table_name`);
    expect(rows).toHaveLength(8);
    expect(rows.filter((row) => row.is_nullable !== "NO")).toEqual([]);
  });

  it("rejects a plot that points at another tenant's site", async () => {
    const error = await insertRejection("plot", {
      tenant_id: w.tenantA,
      site_id: w.siteB1,
      number: "9",
      sort_order: 9,
      area_sqft: 480,
    });
    expect(error).toMatchObject({ code: "23503", constraint: "plot_tenant_id_site_id_fkey" });
  });

  it("rejects a booking whose plot is in another site of the same tenant", async () => {
    const error = await insertRejection("booking", bookingRow(w, { site_id: w.siteA1, plot_id: w.plotA2 }));
    expect(error).toMatchObject({ code: "23503", constraint: "booking_tenant_id_site_id_plot_id_fkey" });
  });

  it("rejects a booking for another tenant's customer", async () => {
    const error = await insertRejection("booking", bookingRow(w, { customer_id: w.customerB1 }));
    expect(error).toMatchObject({ code: "23503", constraint: "booking_tenant_id_customer_id_fkey" });
  });

  it("rejects a payment whose booking is in another site", async () => {
    const error = await insertRejection("payment", paymentRow(w, { site_id: w.siteA2 }));
    expect(error).toMatchObject({ code: "23503", constraint: "payment_tenant_id_site_id_customer_id_booking_id_fkey" });
  });

  it("rejects a payment whose booking belongs to another customer", async () => {
    const error = await insertRejection("payment", paymentRow(w, { customer_id: w.customerA2 }));
    expect(error).toMatchObject({ code: "23503", constraint: "payment_tenant_id_site_id_customer_id_booking_id_fkey" });
  });

  it("rejects a reversal of another tenant's payment", async () => {
    const paymentB = await insert("payment", {
      tenant_id: w.tenantB,
      site_id: w.siteB1,
      customer_id: w.customerB1,
      direction: "incoming",
      purpose: "other",
      amount_paise: 50_000,
      received_by: "staff",
      receipt_number: "R-B",
      client_ref: randomUUID(),
    });
    const error = await insertRejection(
      "payment",
      reversalRow(w, { booking_id: null, purpose: "other", reverses_payment_id: paymentB.id }),
    );
    expect(error.code).toBe("23503");
    expect(error.message).toContain("payment_reversal_matches");
  });

  it("rejects a previous booking in another tenant", async () => {
    const error = await insertRejection("booking", {
      tenant_id: w.tenantB,
      site_id: w.siteB1,
      plot_id: w.plotB1,
      customer_id: w.customerB1,
      number: "B-1",
      total_paise: 100_000,
      ...testBookingPriceColumns(w.priceLists[w.siteB1]!, 100_000n),
      booked_by: "staff",
      previous_booking_id: w.bookingA1,
    });
    expect(error).toMatchObject({ code: "23503", constraint: "booking_tenant_id_previous_booking_id_fkey" });
  });
});

describe("uniqueness among rows that are not soft deleted (AC-3)", () => {
  it("rejects a second plot with the same number in one site", async () => {
    const error = await insertRejection("plot", {
      tenant_id: w.tenantA,
      site_id: w.siteA1,
      number: "1",
      sort_order: 2,
      area_sqft: 480,
    });
    expect(error).toMatchObject({ code: "23505", constraint: "plot_site_id_number_key" });
  });

  it("allows a plot number again once the first plot is soft deleted", async () => {
    await pool.query("UPDATE plot SET deleted_at = now() WHERE id = $1", [w.plotA2]);
    const plot = await insert("plot", {
      tenant_id: w.tenantA,
      site_id: w.siteA2,
      number: "1",
      sort_order: 1,
      area_sqft: 480,
    });
    expect(plot.number).toBe("1");
  });

  it("rejects a second customer with the same mobile in one tenant", async () => {
    const error = await insertRejection("customer", { tenant_id: w.tenantA, name: "Asha again", mobile: "9876543210" });
    expect(error).toMatchObject({ code: "23505", constraint: "customer_tenant_id_mobile_key" });
  });

  it("allows a mobile again once the first customer is soft deleted", async () => {
    await pool.query("UPDATE customer SET deleted_at = now() WHERE id = $1", [w.customerA2]);
    const customer = await insert("customer", { tenant_id: w.tenantA, name: "Ravi again", mobile: "9876543211" });
    expect(customer.mobile).toBe("9876543211");
  });

  it("keeps the same mobile in two tenants as two customers", async () => {
    const { rows } = await pool.query(
      "SELECT tenant_id FROM customer WHERE mobile = '9876543210' AND tenant_id = ANY($1::uuid[])",
      [[w.tenantA, w.tenantB]],
    );
    expect(rows).toHaveLength(2);
  });
});

describe("one live booking per plot (AC-4)", () => {
  it.each(["pending_approval", "active", "completed"])("rejects a second %s booking on a plot", async (status) => {
    const error = await insertRejection("booking", bookingRow(w, { site_id: w.siteA1, plot_id: w.plotA1, status }));
    expect(error).toMatchObject({ code: "23505", constraint: "booking_live_plot_key" });
  });

  it.each(["cancelled", "transferred"])("accepts a %s booking beside the live one", async (status) => {
    const booking = await insert("booking", bookingRow(w, { site_id: w.siteA1, plot_id: w.plotA1, status }));
    expect(booking.status).toBe(status);
  });

  it("lets exactly one of two concurrent bookings on a free plot commit", async () => {
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      const insertSql = `INSERT INTO booking (tenant_id, site_id, plot_id, customer_id, number, total_paise, booked_by,
          price_list_id, list_price_paise, price_snapshot)
        VALUES ($1, $2, $3, $4, $5, 100000, 'staff', $6, $7, $8) RETURNING id`;
      const price = testBookingPriceColumns(w.priceLists[w.siteA2]!, 100_000n);
      const priced = [price.price_list_id, price.list_price_paise, price.price_snapshot];
      const won = await first.query(insertSql, [w.tenantA, w.siteA2, w.plotA2, w.customerA1, "B-first", ...priced]);
      await giveTestPlan(first, {
        tenantId: w.tenantA,
        siteId: w.siteA2,
        bookingId: won.rows[0].id as string,
        totalPaise: 100_000n,
      });
      // The second insert waits on the first's uncommitted index entry, then fails once it commits.
      const blocked = second
        .query(insertSql, [w.tenantA, w.siteA2, w.plotA2, w.customerA2, "B-second", ...priced])
        .then(
          () => null,
          (error: pg.DatabaseError) => error,
        );
      await first.query("COMMIT");
      const error = await blocked;
      await second.query("ROLLBACK");

      expect(error).toMatchObject({ code: "23505", constraint: "booking_live_plot_key" });
      const { rows } = await pool.query("SELECT number FROM booking WHERE plot_id = $1", [w.plotA2]);
      expect(rows).toEqual([{ number: "B-first" }]);
    } finally {
      first.release();
      second.release();
    }
  });
});

describe("the payment ledger (AC-5)", () => {
  it("stores every money column as BIGINT paise", async () => {
    const { rows } = await pool.query(`
      SELECT table_name || '.' || column_name AS name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name LIKE '%\\_paise' ORDER BY 1`);
    expect(rows.map((row) => row.name).toSorted()).toEqual([
      "booking.discount_paise",
      "booking.list_price_paise",
      "booking.total_paise",
      "booking_plan.plan_discount_paise",
      "hold.token_paise",
      "installment.amount_paise",
      "installment.late_fee_paise",
      "installment.original_amount_paise",
      "installment.paid_paise",
      "launch.fee_per_selection_paise",
      "payment.amount_paise",
      "payment_allocation.amount_paise",
      "site.token_paise",
    ]);
    expect(rows.every((row) => row.data_type === "bigint")).toBe(true);
  });

  it.each([0, -100])("rejects a payment of %i paise", async (amount) => {
    const error = await insertRejection("payment", paymentRow(w, { amount_paise: amount }));
    expect(error).toMatchObject({ code: "23514", constraint: "payment_amount_positive" });
  });

  it("rejects a raw DELETE of a payment", async () => {
    const error = await sqlRejection("DELETE FROM payment WHERE id = $1", [w.paymentA1]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain("payment_immutable");
  });

  it.each([
    ["amount_paise", 1],
    ["note", "edited"],
    ["booking_id", null],
    ["received_at", "2020-01-01T00:00:00Z"],
    ["receipt_number", "R-other"],
  ])("rejects a raw UPDATE of %s", async (column, value) => {
    const error = await sqlRejection(`UPDATE payment SET ${column} = $2 WHERE id = $1`, [w.paymentA1, value]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain("payment_immutable");
  });

  it("allows an UPDATE of updated_at and updated_by", async () => {
    await pool.query("UPDATE payment SET updated_at = now(), updated_by = 'accountant' WHERE id = $1", [w.paymentA1]);
    const { rows } = await pool.query("SELECT status, updated_by, amount_paise FROM payment WHERE id = $1", [
      w.paymentA1,
    ]);
    expect(rows[0]).toEqual({ status: "cleared", updated_by: "accountant", amount_paise: "50000" });
  });

  it.each(["pending", "bounced"])("rejects a cash payment recorded as %s", async (status) => {
    const error = await insertRejection("payment", paymentRow(w, { status }));
    expect(error).toMatchObject({ code: "23514", constraint: "payment_cash_cleared" });
  });

  it.each(["pending", "bounced"])("rejects moving a cleared cash payment to %s", async (status) => {
    const error = await sqlRejection("UPDATE payment SET status = $2 WHERE id = $1", [w.paymentA1, status]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain(
      `payment_immutable: a payment status moves only from pending to cleared or bounced`,
    );
  });

  it("moves a status only from pending to cleared or bounced (future cheques)", async () => {
    // Cash is the only mode so far, so the rule runs on a session's temporary copy of the table that
    // carries payment_immutable but not the payment_cash_cleared CHECK.
    const client = await pool.connect();
    try {
      await client.query("CREATE TEMP TABLE cheque (LIKE payment INCLUDING DEFAULTS)");
      await client.query(
        "CREATE TRIGGER cheque_immutable BEFORE UPDATE OR DELETE ON cheque FOR EACH ROW EXECUTE FUNCTION payment_immutable()",
      );
      const cheque = async (status: string): Promise<string> => {
        const { rows } = await client.query(
          `INSERT INTO cheque (tenant_id, site_id, customer_id, direction, purpose, amount_paise, received_by, receipt_number, client_ref, status)
           VALUES ($1, $2, $3, 'incoming', 'installment', 50000, 'staff', 'R-1', $4, $5) RETURNING id`,
          [w.tenantA, w.siteA1, w.customerA1, randomUUID(), status],
        );
        return rows[0].id;
      };
      const move = (id: string, status: string) =>
        client.query("UPDATE cheque SET status = $2 WHERE id = $1 RETURNING status", [id, status]);

      expect((await move(await cheque("pending"), "cleared")).rows).toEqual([{ status: "cleared" }]);
      expect((await move(await cheque("pending"), "bounced")).rows).toEqual([{ status: "bounced" }]);
      for (const [from, to] of [
        ["bounced", "cleared"],
        ["bounced", "pending"],
        ["cleared", "bounced"],
        ["cleared", "pending"],
      ] as const) {
        const id = await cheque(from);
        const error = await rejection(() => move(id, to));
        expect(error.message).toContain(`(${from} to ${to} refused)`);
      }

      // A pending cheque can be touched (who last looked at it) without its status moving.
      const waiting = await cheque("pending");
      const { rows } = await client.query(
        "UPDATE cheque SET status = 'pending', updated_by = 'accountant' WHERE id = $1 RETURNING status, updated_by",
        [waiting],
      );
      expect(rows).toEqual([{ status: "pending", updated_by: "accountant" }]);
    } finally {
      await client.query("DROP TABLE IF EXISTS cheque");
      client.release();
    }
  });
});

describe("booking sale terms never change (spec 0003 key invariants)", () => {
  it.each([
    ["tenant_id", () => w.tenantB],
    ["site_id", () => w.siteA2],
    ["plot_id", () => w.plotA2],
    ["customer_id", () => w.customerA2],
    ["number", () => "B-2"],
    ["booked_at", () => "2020-01-01T00:00:00Z"],
    ["previous_booking_id", () => randomUUID()],
    ["total_paise", () => 90_000],
    ["list_price_paise", () => 110_000],
    ["discount_paise", () => 10_000],
    ["price_snapshot", () => JSON.stringify({ baseRatePaisePerSqft: 1 })],
    ["price_list_id", () => randomUUID()],
    ["discount_reason", () => "Festival offer"],
  ])("rejects a raw UPDATE of %s", async (column, value) => {
    const error = await sqlRejection(`UPDATE booking SET ${column} = $2 WHERE id = $1`, [w.bookingA1, value()]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain(`booking_immutable: the sale terms of a booking never change (tried: ${column})`);
  });

  it("names every frozen column a statement tried to change", async () => {
    const error = await sqlRejection(
      "UPDATE booking SET total_paise = 90000, number = 'B-2', status = 'completed' WHERE id = $1",
      [w.bookingA1],
    );
    expect(error.message).toContain("(tried: number, total_paise)");
  });

  it("lets the status, milestone dates, and broker move, and accepts a frozen column written back unchanged", async () => {
    // Spec 0011: a booking completes only once paid, so the balance is paid in the same transaction.
    await inTestTransaction(pool, async (client) => {
      const { rows: paid } = await client.query(
        `INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, amount_paise,
           received_by, receipt_number, client_ref)
         VALUES ($1, $2, $3, $4, 'incoming', 'installment', 50000, 'staff', $5, $6) RETURNING id`,
        [w.tenantA, w.siteA1, w.customerA1, w.bookingA1, `R-${randomUUID()}`, randomUUID()],
      );
      const { rows: row } = await client.query(
        "UPDATE installment SET paid_paise = amount_paise, status = 'paid' WHERE booking_id = $1 RETURNING id",
        [w.bookingA1],
      );
      await client.query(
        `INSERT INTO payment_allocation (tenant_id, site_id, payment_id, booking_id, installment_id, kind, amount_paise)
         VALUES ($1, $2, $3, $4, $5, 'installment', 50000)`,
        [w.tenantA, w.siteA1, (paid[0] as { id: string }).id, w.bookingA1, (row[0] as { id: string }).id],
      );
      await client.query(
        `UPDATE booking SET status = 'completed', agreement_signed_at = now(), no_dues_issued_at = now(),
           broker_id = NULL, total_paise = total_paise, price_snapshot = price_snapshot WHERE id = $1`,
        [w.bookingA1],
      );
    });
    const { rows } = await pool.query("SELECT status, total_paise, number FROM booking WHERE id = $1", [w.bookingA1]);
    expect(rows[0]).toEqual({ status: "completed", total_paise: "100000", number: "B-1" });
  });

  it("rejects a raw DELETE of a booking, even as the owner", async () => {
    const error = await sqlRejection("DELETE FROM booking WHERE id = $1", [w.bookingA1]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain("booking_immutable: bookings are never deleted");
  });

  it("lets a cancellation move the status and stamp cancelled_at (#38)", async () => {
    await pool.query("UPDATE booking SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [w.bookingA1]);
    const { rows } = await pool.query(
      "SELECT status, cancelled_at IS NOT NULL AS stamped, total_paise FROM booking WHERE id = $1",
      [w.bookingA1],
    );
    expect(rows[0]).toEqual({ status: "cancelled", stamped: true, total_paise: "100000" });
  });

  it("lets a transfer end the old booking and start a new one that points back to it (#39)", async () => {
    await pool.query("UPDATE booking SET status = 'transferred' WHERE id = $1", [w.bookingA1]);
    const next = await insert(
      "booking",
      bookingRow(w, {
        site_id: w.siteA1,
        plot_id: w.plotA1,
        customer_id: w.customerA2,
        previous_booking_id: w.bookingA1,
      }),
    );
    expect(next).toMatchObject({ status: "active", previous_booking_id: w.bookingA1, plot_id: w.plotA1 });
    const { rows } = await pool.query("SELECT status, customer_id FROM booking WHERE id = $1", [w.bookingA1]);
    expect(rows[0]).toEqual({ status: "transferred", customer_id: w.customerA1 });
  });

  it("accepts a price snapshot written back with its keys in another order (jsonb compares values)", async () => {
    const priced = await insert(
      "booking",
      bookingRow(w, { price_snapshot: JSON.stringify({ baseRatePaisePerSqft: 375_000, premiums: ["corner"] }) }),
    );
    await pool.query("UPDATE booking SET price_snapshot = $2 WHERE id = $1", [
      priced.id,
      JSON.stringify({ premiums: ["corner"], baseRatePaisePerSqft: 375_000 }),
    ]);
    const changed = await sqlRejection("UPDATE booking SET price_snapshot = $2 WHERE id = $1", [
      priced.id,
      JSON.stringify({ premiums: [], baseRatePaisePerSqft: 375_000 }),
    ]);
    expect(changed.message).toContain("(tried: price_snapshot)");
  });
});

describe("reversals (AC-6)", () => {
  it("accepts a reversal that copies the original with the opposite direction, and leaves the original unchanged", async () => {
    const reversal = await insert("payment", reversalRow(w));
    expect(reversal).toMatchObject({ direction: "outgoing", amount_paise: "50000", reverses_payment_id: w.paymentA1 });
    const { rows } = await pool.query("SELECT direction, amount_paise, status FROM payment WHERE id = $1", [
      w.paymentA1,
    ]);
    expect(rows[0]).toEqual({ direction: "incoming", amount_paise: "50000", status: "cleared" });
  });

  it.each([
    ["a different amount", { amount_paise: 49_999 }],
    ["the same direction", { direction: "incoming" }],
    ["no booking", { booking_id: null }],
    ["a different purpose", { purpose: "token" }],
  ])("rejects a reversal with %s", async (_label, overrides) => {
    const error = await insertRejection("payment", reversalRow(w, overrides));
    expect(error.code).toBe("23514");
    expect(error.message).toContain("payment_reversal_matches");
  });

  it("rejects a reversal without a reason", async () => {
    const error = await insertRejection("payment", reversalRow(w, { reversal_reason: null }));
    expect(error).toMatchObject({ code: "23514", constraint: "payment_reversal_has_reason" });
  });

  it("rejects a reason on a payment that reverses nothing", async () => {
    const error = await insertRejection("payment", paymentRow(w, { reversal_reason: "why" }));
    expect(error).toMatchObject({ code: "23514", constraint: "payment_reversal_has_reason" });
  });

  it("rejects a second reversal of the same payment", async () => {
    await insert("payment", reversalRow(w));
    const error = await insertRejection("payment", reversalRow(w, { reversal_reason: "again" }));
    expect(error).toMatchObject({ code: "23505", constraint: "payment_reverses_payment_id_key" });
  });

  it("rejects a reversal of a reversal", async () => {
    const reversal = await insert("payment", reversalRow(w));
    const error = await insertRejection(
      "payment",
      reversalRow(w, { direction: "incoming", reverses_payment_id: reversal.id }),
    );
    expect(error.code).toBe("23514");
    expect(error.message).toContain("cannot be reversed");
  });
});

describe("client_ref idempotency (AC-7)", () => {
  it("rejects a client_ref already used in the same tenant", async () => {
    const { rows } = await pool.query("SELECT client_ref FROM payment WHERE id = $1", [w.paymentA1]);
    const error = await insertRejection("payment", paymentRow(w, { client_ref: rows[0].client_ref }));
    expect(error).toMatchObject({ code: "23505", constraint: "payment_tenant_id_client_ref_key" });
  });

  it("accepts the same client_ref in another tenant", async () => {
    const { rows } = await pool.query("SELECT client_ref FROM payment WHERE id = $1", [w.paymentA1]);
    const payment = await insert("payment", {
      tenant_id: w.tenantB,
      site_id: w.siteB1,
      customer_id: w.customerB1,
      direction: "incoming",
      purpose: "other",
      amount_paise: 50_000,
      received_by: "staff",
      receipt_number: "R-1",
      client_ref: rows[0].client_ref,
    });
    expect(payment.client_ref).toBe(rows[0].client_ref);
  });
});

describe("named CHECK constraints (AC-15)", () => {
  const blockPlot = (set: string) => sqlRejection(`UPDATE plot SET ${set} WHERE id = $1`, [w.plotA2]);

  it("rejects a blocked plot without status_before_block", async () => {
    const error = await blockPlot("status = 'blocked', blocked_reason = 'court case'");
    expect(error).toMatchObject({ code: "23514", constraint: "plot_blocked_has_reason" });
  });

  it("rejects a blocked plot without blocked_reason", async () => {
    const error = await blockPlot("status = 'blocked', status_before_block = status");
    expect(error).toMatchObject({ code: "23514", constraint: "plot_blocked_has_reason" });
  });

  it("accepts a block that stores the status from before it", async () => {
    await pool.query(
      "UPDATE plot SET status = 'blocked', blocked_reason = 'court case', status_before_block = status WHERE id = $1",
      [w.plotA2],
    );
    const { rows } = await pool.query("SELECT status, status_before_block FROM plot WHERE id = $1", [w.plotA2]);
    expect(rows[0]).toEqual({ status: "blocked", status_before_block: "available" });
  });

  it("rejects blocked as the status to restore", async () => {
    const error = await blockPlot("status_before_block = 'blocked'");
    expect(error).toMatchObject({ code: "23514", constraint: "plot_status_before_block_not_blocked" });
  });

  it("rejects a reserved plot without a reason", async () => {
    const error = await blockPlot("status = 'reserved'");
    expect(error).toMatchObject({ code: "23514", constraint: "plot_reserved_has_reason" });
  });

  it.each([
    ["area_sqft", 0, "plot_area_positive"],
    ["width_ft", 0, "plot_width_positive"],
    ["depth_ft", -1, "plot_depth_positive"],
    ["road_width_m", 0, "plot_road_width_positive"],
  ])("rejects a plot with %s = %s", async (column, value, constraint) => {
    const error = await blockPlot(`${column} = ${value}`);
    expect(error).toMatchObject({ code: "23514", constraint });
  });

  it("rejects a booking whose total is not list price minus discount", async () => {
    const error = await insertRejection(
      "booking",
      bookingRow(w, {
        list_price_paise: 100_000,
        discount_paise: 5_000,
        discount_reason: "Offer",
        total_paise: 90_000,
      }),
    );
    expect(error).toMatchObject({ code: "23514", constraint: "booking_total_matches_list_price" });
  });

  it("accepts a booking whose total is list price minus discount", async () => {
    const booking = await insert(
      "booking",
      bookingRow(w, {
        list_price_paise: 100_000,
        discount_paise: 5_000,
        discount_reason: "Offer",
        total_paise: 95_000,
      }),
    );
    expect(booking.total_paise).toBe("95000");
  });

  it("rejects a booking total of zero and a negative discount", async () => {
    expect(await insertRejection("booking", bookingRow(w, { total_paise: 0 }))).toMatchObject({
      constraint: "booking_total_positive",
    });
    expect(await insertRejection("booking", bookingRow(w, { discount_paise: -1 }))).toMatchObject({
      constraint: "booking_discount_not_negative",
    });
  });

  it("rejects a payment that is not a reversal and has no receipt number", async () => {
    const error = await insertRejection("payment", paymentRow(w, { receipt_number: null }));
    expect(error).toMatchObject({ code: "23514", constraint: "payment_receipt_required" });
  });

  it("rejects an incoming refund and accepts an outgoing one", async () => {
    const error = await insertRejection("payment", paymentRow(w, { purpose: "refund" }));
    expect(error).toMatchObject({ code: "23514", constraint: "payment_refund_outgoing" });
    const refund = await insert("payment", paymentRow(w, { purpose: "refund", direction: "outgoing" }));
    expect(refund.purpose).toBe("refund");
  });

  it.each(["+919876543299", "5876543299", "987654329", "98765432999", "98765 4329"])(
    "rejects the mobile %s",
    async (mobile) => {
      const error = await insertRejection("customer", { tenant_id: w.tenantA, name: "X", mobile });
      expect(error).toMatchObject({ code: "23514", constraint: "customer_mobile_india" });
    },
  );

  it("rejects a blank tenant name", async () => {
    const error = await insertRejection("tenant", { name: "   " });
    expect(error).toMatchObject({ code: "23514", constraint: "tenant_name_not_blank" });
  });

  it("rejects a number sequence below 1", async () => {
    const error = await insertRejection("number_sequence", { tenant_id: w.tenantA, scope: "receipt:x", next_value: 0 });
    expect(error).toMatchObject({ code: "23514", constraint: "number_sequence_next_value_positive" });
  });
});

describe("values the database supplies (value sourcing)", () => {
  it("gives new rows a version 7 uuid", async () => {
    const tenant = await insert("tenant", { name: `Defaults ${randomUUID()}` });
    const { rows } = await pool.query("SELECT uuid_extract_version($1::uuid) AS version", [tenant.id]);
    expect(rows[0].version).toBe(7);
  });

  it("starts a new plot available, at status version 0, stamped by the server clock", async () => {
    const plot = await insert("plot", {
      tenant_id: w.tenantA,
      site_id: w.siteA1,
      number: "2",
      sort_order: 2,
      area_sqft: 480,
    });
    const { rows } = await pool.query("SELECT abs(extract(epoch FROM now() - $1::timestamptz)) AS seconds", [
      plot.status_changed_at,
    ]);
    expect(plot).toMatchObject({ status: "available", status_version: 0 });
    expect(Number(rows[0].seconds)).toBeLessThan(5);
  });

  it("stamps received_at from the server clock and defaults to cash, cleared", async () => {
    const payment = await insert("payment", paymentRow(w));
    const { rows } = await pool.query("SELECT abs(extract(epoch FROM now() - $1::timestamptz)) AS seconds", [
      payment.received_at,
    ]);
    expect(payment).toMatchObject({ mode: "cash", status: "cleared" });
    expect(Number(rows[0].seconds)).toBeLessThan(5);
  });
});

describe("site codes (spec 0005, AC-19)", () => {
  const setCode = (site: string, code: string) => sqlRejection("UPDATE site SET code = $2 WHERE id = $1", [site, code]);

  it.each(["ap", "A", "ABCDEFG", "A-1", "AP "])("rejects the code %j", async (code) => {
    const error = await setCode(w.siteA2, code);
    expect(error).toMatchObject({ code: "23514", constraint: "site_code_format" });
  });

  it("keeps a code unique per builder, soft deleted sites included, and allows it in another builder", async () => {
    await pool.query("UPDATE site SET code = 'AP' WHERE id = $1", [w.siteA2]);
    const taken = await insertRejection("site", {
      tenant_id: w.tenantA,
      name: "Site",
      slug: `site-${randomUUID()}`,
      code: "AP",
    });
    expect(taken).toMatchObject({ code: "23505", constraint: "site_tenant_code_key" });

    await pool.query("UPDATE site SET deleted_at = now() WHERE id = $1", [w.siteA2]);
    const reused = await insertRejection("site", {
      tenant_id: w.tenantA,
      name: "Site",
      slug: `site-${randomUUID()}`,
      code: "AP",
    });
    expect(reused).toMatchObject({ code: "23505", constraint: "site_tenant_code_key" });

    const other = await insert("site", {
      tenant_id: w.tenantB,
      name: "Site",
      slug: `site-${randomUUID()}`,
      code: "AP",
    });
    expect(other.code).toBe("AP");
  });

  it("lets a code change while the site has no booking or payment", async () => {
    await pool.query("UPDATE site SET code = 'NEW1' WHERE id = $1", [w.siteA2]);
    const { rows } = await pool.query("SELECT code FROM site WHERE id = $1", [w.siteA2]);
    expect(rows[0].code).toBe("NEW1");
  });

  it("freezes the code once the site has a booking", async () => {
    const error = await setCode(w.siteA1, "NEW2");
    expect(error.code).toBe("23001");
    expect(error.message).toContain("site_code_frozen");
  });

  it("freezes the code once the site has a payment, even with no booking", async () => {
    await insert("payment", {
      tenant_id: w.tenantA,
      site_id: w.siteA2,
      customer_id: w.customerA2,
      direction: "incoming",
      purpose: "other",
      amount_paise: 50_000,
      received_by: "staff",
      receipt_number: `R-${randomUUID()}`,
      client_ref: randomUUID(),
    });
    const error = await setCode(w.siteA2, "NEW3");
    expect(error.code).toBe("23001");
    expect(error.message).toContain("site_code_frozen");
  });
});

describe("holds (spec 0005, AC-19)", () => {
  const holdRow = (overrides: Row = {}): Row => ({
    tenant_id: w.tenantA,
    site_id: w.siteA2,
    plot_id: w.plotA2,
    customer_id: w.customerA1,
    held_by: "staff",
    // Spec 0016: every active hold has a deadline (hold_active_has_expiry).
    expires_at: new Date(Date.now() + 60 * 60_000),
    ...overrides,
  });
  const ended = { ended_at: new Date(), ended_by: "staff" };

  it("keeps at most one active hold per plot, beside any number of ended ones", async () => {
    await insert("hold", holdRow({ status: "released", release_reason: "no_cash", ...ended }));
    await insert("hold", holdRow());
    const error = await insertRejection("hold", holdRow({ customer_id: w.customerA2 }));
    expect(error).toMatchObject({ code: "23505", constraint: "hold_active_plot_key" });
  });

  it("rejects a hold on a plot of another site", async () => {
    const error = await insertRejection("hold", holdRow({ site_id: w.siteA1 }));
    expect(error).toMatchObject({ code: "23503", constraint: "hold_tenant_id_site_id_plot_id_fkey" });
  });

  it.each([
    ["a negative token", { token_paise: -1 }, "hold_token_nonnegative"],
    ["an active hold with an end time", { ended_at: new Date() }, "hold_ended_matches_status"],
    ["an ended hold with no end time", { status: "released", release_reason: "no_cash" }, "hold_ended_matches_status"],
    ["a released hold with no reason", { status: "released", ...ended }, "hold_release_reason_matches"],
    ["a reason on an active hold", { release_reason: "no_cash" }, "hold_release_reason_matches"],
    [
      "the reason other with a blank note",
      { status: "released", release_reason: "other", release_note: "  ", ...ended },
      "hold_other_needs_note",
    ],
    ["a converted hold with no booking", { status: "converted", ...ended }, "hold_booking_matches"],
  ])("rejects %s", async (_label, overrides, constraint) => {
    const error = await insertRejection("hold", holdRow(overrides));
    expect(error).toMatchObject({ code: "23514", constraint });
  });

  it("accepts the reason other with a note, and a converted hold that names its booking", async () => {
    const released = await insert(
      "hold",
      holdRow({ status: "released", release_reason: "other", release_note: "came back tomorrow", ...ended }),
    );
    expect(released.release_reason).toBe("other");
    const converted = await insert(
      "hold",
      holdRow({ site_id: w.siteA1, plot_id: w.plotA1, status: "converted", booking_id: w.bookingA1, ...ended }),
    );
    expect(converted.booking_id).toBe(w.bookingA1);
    const again = await insertRejection(
      "hold",
      holdRow({ site_id: w.siteA1, plot_id: w.plotA1, status: "converted", booking_id: w.bookingA1, ...ended }),
    );
    expect(again).toMatchObject({ code: "23505", constraint: "hold_tenant_id_booking_id_key" });
  });

  it("keeps a hold extension later with a note, and never changes or deletes it (spec 0016, AC-14)", async () => {
    const hold = await insert("hold", holdRow());
    const from = hold.expires_at as Date;
    const extension = (overrides: Row = {}): Row => ({
      tenant_id: w.tenantA,
      site_id: w.siteA2,
      hold_id: hold.id,
      from_expires_at: from,
      to_expires_at: new Date(from.getTime() + 60_000),
      note: "Buyer travelling",
      ...overrides,
    });
    expect(await insertRejection("hold_extension", extension({ to_expires_at: from }))).toMatchObject({
      code: "23514",
      constraint: "hold_extension_later",
    });
    expect(await insertRejection("hold_extension", extension({ note: "  " }))).toMatchObject({
      code: "23514",
      constraint: "hold_extension_note",
    });

    const row = await insert("hold_extension", extension());
    const updated = await sqlRejection("UPDATE hold_extension SET note = 'Changed' WHERE id = $1", [row.id]);
    expect(updated.message).toContain("hold_extension_immutable");
    const deleted = await sqlRejection("DELETE FROM hold_extension WHERE id = $1", [row.id]);
    expect(deleted.message).toContain("hold_extension_immutable");
  });
});

describe("map_editor migration (spec 0007, AC-26)", () => {
  it("keeps every hand written CHECK, trigger, and named index, and lets the app delete a draft row", async () => {
    const checks = await db.$queryRaw<{ name: string }[]>`
      SELECT conname AS name FROM pg_constraint
      WHERE contype = 'c' AND connamespace = 'public'::regnamespace`;
    const presentChecks = new Set(checks.map((row) => row.name));
    expect(EXPECTED_MAP_EDITOR_CHECKS.filter((name) => !presentChecks.has(name))).toEqual([]);

    const triggers = await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname IN ('layout_map', 'map_draft', 'map_shape')`;
    const names = triggers.map((row) => row.name).filter((name) => !EXPECTED_AUDIT_TRIGGERS.includes(name));
    expect(names.toSorted()).toEqual(EXPECTED_MAP_EDITOR_TRIGGERS);

    const indexes = await db.$queryRaw<{ name: string }[]>`
      SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(${EXPECTED_MAP_EDITOR_INDEXES})`;
    expect(indexes.map((row) => row.name).toSorted()).toEqual(EXPECTED_MAP_EDITOR_INDEXES);

    const [grant] = await db.$queryRaw<{ allowed: boolean }[]>`
      SELECT has_table_privilege('site_saathi_app', 'map_draft', 'DELETE') AS allowed`;
    expect(grant?.allowed).toBe(true);
  });

  async function planFile(): Promise<string> {
    const id = randomUUID();
    await insert("stored_file", {
      id,
      key: `${w.tenantA}/${w.siteA1}/layout_plan/${id}.png`,
      kind: "layout_plan",
      size: 1,
      mime: "image/png",
      sha256: "0".repeat(64),
      tenant_id: w.tenantA,
      site_id: w.siteA1,
    });
    return id;
  }

  async function draftVersion(version: number, overrides: Row = {}): Promise<Row> {
    return insert("layout_map", {
      tenant_id: w.tenantA,
      site_id: w.siteA1,
      version,
      source_file_id: await planFile(),
      ...overrides,
    });
  }

  async function publishedVersion(version: number): Promise<Row> {
    const map = await draftVersion(version, {
      prep_status: "ready",
      background_file_id: await planFile(),
      canvas_width: 100,
      canvas_height: 80,
    });
    await pool.query(
      "UPDATE layout_map SET status = 'published', scale_ft_per_unit = 0.5, published_at = now(), published_by = 'admin' WHERE id = $1",
      [map.id],
    );
    return map;
  }

  it("keeps one draft and one published version per site, and version numbers unique", async () => {
    await draftVersion(1);
    const second = await rejection(() => draftVersion(2));
    expect(second).toMatchObject({ code: "23505", constraint: "layout_map_one_draft" });
    const reused = await rejection(() => draftVersion(1, { status: "discarded", discarded_at: new Date() }));
    expect(reused).toMatchObject({ code: "23505", constraint: "layout_map_site_id_version_key" });
  });

  it.each([
    ["a ready version with no background", 1, { prep_status: "ready" }, "layout_map_ready_complete"],
    ["a failed version with no reason", 1, { prep_status: "failed" }, "layout_map_failed_reason"],
    ["a north angle of 360", 1, { north_deg: 360 }, "layout_map_north_range"],
    ["a version number of 0", 0, {}, "layout_map_version_positive"],
  ])("rejects %s", async (_label, version, overrides, constraint) => {
    const error = await rejection(() => draftVersion(version, overrides));
    expect(error).toMatchObject({ code: "23514", constraint });
  });

  it("allows only draft to published or discarded, and published to archived", async () => {
    const map = await publishedVersion(1);
    const back = await sqlRejection("UPDATE layout_map SET status = 'draft' WHERE id = $1", [map.id]);
    expect(back.code).toBe("23001");
    expect(back.message).toContain("layout_map_flow");

    const draft = await draftVersion(2);
    const skip = await sqlRejection("UPDATE layout_map SET status = 'archived', archived_at = now() WHERE id = $1", [
      draft.id,
    ]);
    expect(skip.message).toContain("layout_map_flow");

    await pool.query("UPDATE layout_map SET status = 'archived', archived_at = now() WHERE id = $1", [map.id]);
    const { rows } = await pool.query("SELECT status FROM layout_map WHERE id = $1", [map.id]);
    expect(rows[0].status).toBe("archived");
  });

  it("freezes a published version's content and every version's identity", async () => {
    const map = await publishedVersion(1);
    const labels = await sqlRejection(`UPDATE layout_map SET labels = '[{"id":"x"}]' WHERE id = $1`, [map.id]);
    expect(labels.message).toContain("layout_map_flow");
    const prep = await sqlRejection("UPDATE layout_map SET canvas_width = 50 WHERE id = $1", [map.id]);
    expect(prep.message).toContain("layout_map_flow");
    const renumber = await sqlRejection("UPDATE layout_map SET version = 9 WHERE id = $1", [map.id]);
    expect(renumber.message).toContain("layout_map_flow");
  });

  it("keeps a draft document only beside a draft version, with an all or nothing lock", async () => {
    const draft = await draftVersion(1);
    const row = { layout_map_id: draft.id, tenant_id: w.tenantA, site_id: w.siteA1, doc: {} };
    const half = await insertRejection("map_draft", { ...row, lock_token: randomUUID() });
    expect(half).toMatchObject({ code: "23514", constraint: "map_draft_lock_complete" });

    await pool.query("UPDATE layout_map SET status = 'discarded', discarded_at = now() WHERE id = $1", [draft.id]);
    const orphan = await insertRejection("map_draft", row);
    expect(orphan.code).toBe("23001");
    expect(orphan.message).toContain("map_draft_parent_draft");
  });

  it("links a plot exactly from a plot shape, and never changes or deletes a shape", async () => {
    const map = await publishedVersion(1);
    const shape = {
      tenant_id: w.tenantA,
      site_id: w.siteA1,
      layout_map_id: map.id,
      polygon: JSON.stringify([
        [0, 0],
        [1, 0],
        [1, 1],
      ]),
    };
    const unlinked = await insertRejection("map_shape", { ...shape, kind: "plot" });
    expect(unlinked).toMatchObject({ code: "23514", constraint: "map_shape_plot_link" });
    const road = await insertRejection("map_shape", { ...shape, kind: "road", plot_id: w.plotA1 });
    expect(road).toMatchObject({ code: "23514", constraint: "map_shape_plot_link" });

    const plot = await insert("map_shape", { ...shape, kind: "plot", plot_id: w.plotA1 });
    const twice = await insertRejection("map_shape", { ...shape, kind: "plot", plot_id: w.plotA1 });
    expect(twice).toMatchObject({ code: "23505", constraint: "map_shape_layout_map_id_plot_id_key" });

    const update = await sqlRejection("UPDATE map_shape SET label = 'x' WHERE id = $1", [plot.id]);
    expect(update.message).toContain("map_shape_immutable");
    const remove = await sqlRejection("DELETE FROM map_shape WHERE id = $1", [plot.id]);
    expect(remove.message).toContain("map_shape_immutable");
  });

  describe("plan_detection migration (spec 0008, AC-28)", () => {
    it("keeps layout_map_detecting_complete and the replaced layout_map_flow", async () => {
      const checks = await db.$queryRaw<{ name: string }[]>`
        SELECT conname AS name FROM pg_constraint
        WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conname = ANY(${EXPECTED_PLAN_DETECTION_CHECKS})`;
      expect(checks.map((row) => row.name)).toEqual(EXPECTED_PLAN_DETECTION_CHECKS);

      const [flow] = await db.$queryRaw<
        { source: string }[]
      >`SELECT prosrc AS source FROM pg_proc WHERE proname = 'layout_map_flow'`;
      expect(flow?.source).toContain(`NEW."detection" IS DISTINCT FROM OLD."detection"`);
      expect(flow?.source).toContain(`NEW."plan_table"`);
    });

    it("rejects a detecting version with no background", async () => {
      const error = await rejection(() => draftVersion(1, { prep_status: "detecting" }));
      expect(error).toMatchObject({ code: "23514", constraint: "layout_map_detecting_complete" });
    });

    it("writes the detection report once, only while the version is a draft", async () => {
      const draft = await draftVersion(1, {
        prep_status: "detecting",
        background_file_id: await planFile(),
        canvas_width: 100,
        canvas_height: 80,
      });
      await pool.query(`UPDATE layout_map SET prep_status = 'ready', detection = '{"outcome":"none"}' WHERE id = $1`, [
        draft.id,
      ]);
      const twice = await sqlRejection(`UPDATE layout_map SET detection = '{"outcome":"found"}' WHERE id = $1`, [
        draft.id,
      ]);
      expect(twice.code).toBe("23001");
      expect(twice.message).toContain("layout_map_flow");

      await pool.query("UPDATE layout_map SET status = 'discarded', discarded_at = now() WHERE id = $1", [draft.id]);
      const published = await publishedVersion(2);
      const late = await sqlRejection(`UPDATE layout_map SET detection = '{"outcome":"none"}' WHERE id = $1`, [
        published.id,
      ]);
      expect(late.message).toContain("layout_map_flow");
    });

    it("lets publish write the plan table, then freezes it", async () => {
      const draft = await draftVersion(1, {
        prep_status: "ready",
        background_file_id: await planFile(),
        canvas_width: 100,
        canvas_height: 80,
      });
      await pool.query(
        `UPDATE layout_map SET status = 'published', scale_ft_per_unit = 0.5, published_at = now(), published_by = 'admin',
           plan_table = '[{"id":"r1","number":"1","areaSqft":752,"box":null}]' WHERE id = $1`,
        [draft.id],
      );
      const changed = await sqlRejection(`UPDATE layout_map SET plan_table = '[]' WHERE id = $1`, [draft.id]);
      expect(changed.message).toContain("layout_map_flow");
    });
  });
});

describe("price lists (spec 0010, AC-12, AC-15, AC-17)", () => {
  const inAnHour = () => new Date(Date.now() + 3_600_000);

  it("starts every version as a draft and never deletes one", async () => {
    const published = await insertRejection("price_list", {
      tenant_id: w.tenantA,
      site_id: w.siteA1,
      version: 99,
      status: "published",
    });
    expect(published.message).toContain("price_list_flow: a version starts as a draft");

    const deleted = await sqlRejection("DELETE FROM price_list WHERE id = $1", [w.priceLists[w.siteA1]]);
    expect(deleted.code).toBe("23001");
    expect(deleted.message).toContain("price_list_flow: price lists are never deleted");
  });

  it("never changes a published version's content, and withdraws only an upcoming one", async () => {
    const inForce = w.priceLists[w.siteA1];
    const edited = await sqlRejection("UPDATE price_list SET base_rate_paise_per_sqft = 1 WHERE id = $1", [inForce]);
    expect(edited.message).toContain("price_list_flow: a published version never changes");
    const late = await sqlRejection(
      "UPDATE price_list SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by = 'admin' WHERE id = $1",
      [inForce],
    );
    expect(late.message).toContain("price_list_flow: only an upcoming version can be withdrawn");

    const upcoming = await publishTestPriceList(
      pool,
      { tenantId: w.tenantA, siteId: w.siteA1 },
      {
        effectiveFrom: inAnHour(),
      },
    );
    await pool.query(
      "UPDATE price_list SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by = 'admin' WHERE id = $1",
      [upcoming.id],
    );
    const again = await sqlRejection("UPDATE price_list SET note = 'x' WHERE id = $1", [upcoming.id]);
    expect(again.message).toContain("price_list_flow: a withdrawn version never changes");
  });

  it("keeps one draft per site and one version taking effect per instant", async () => {
    const draft = () =>
      insert("price_list", {
        tenant_id: w.tenantA,
        site_id: w.siteA2,
        version: Math.floor(Math.random() * 1_000_000) + 10,
      });
    await draft();
    expect(await rejection(draft)).toMatchObject({ code: "23505", constraint: "price_list_one_draft" });

    const at = inAnHour();
    await publishTestPriceList(pool, { tenantId: w.tenantB, siteId: w.siteB1 }, { effectiveFrom: at });
    const twin = await rejection(() =>
      publishTestPriceList(pool, { tenantId: w.tenantB, siteId: w.siteB1 }, { effectiveFrom: at }),
    );
    expect(twin).toMatchObject({ code: "23505", constraint: "price_list_published_effective_key" });
  });

  it("gives a hold the list in force at its insert, ignoring any value sent, and keeps it", async () => {
    await publishTestPriceList(pool, { tenantId: w.tenantA, siteId: w.siteA2 }, { effectiveFrom: inAnHour() });
    const hold = await insert("hold", {
      tenant_id: w.tenantA,
      site_id: w.siteA2,
      plot_id: w.plotA2,
      customer_id: w.customerA1,
      held_by: "staff",
      price_list_id: randomUUID(),
      expires_at: inAnHour(),
    });
    expect(hold.price_list_id).toBe(w.priceLists[w.siteA2]);

    const moved = await sqlRejection("UPDATE hold SET price_list_id = NULL WHERE id = $1", [hold.id]);
    expect(moved.message).toContain("hold_price_list_frozen");
  });

  it("gives a hold no list on a site with none in force", async () => {
    const site = randomUUID();
    await insert("site", { id: site, tenant_id: w.tenantA, name: "Site", slug: `site-${site}`, code: testSiteCode() });
    const plot = await insert("plot", {
      tenant_id: w.tenantA,
      site_id: site,
      number: "1",
      sort_order: 1,
      area_sqft: 480,
    });
    const hold = await insert("hold", {
      tenant_id: w.tenantA,
      site_id: site,
      plot_id: plot.id,
      customer_id: w.customerA1,
      held_by: "staff",
      expires_at: inAnHour(),
    });
    expect(hold.price_list_id).toBeNull();
  });

  it.each(["price_list_id", "list_price_paise", "price_snapshot"])(
    "refuses a new booking without its %s",
    async (column) => {
      const error = await insertRejection("booking", bookingRow(w, { [column]: null }));
      expect(error.code).toBe("23514");
      expect(error.message).toContain("booking_priced");
    },
  );

  it("requires a reason exactly when there is a discount", async () => {
    const unexplained = await insertRejection(
      "booking",
      bookingRow(w, { list_price_paise: 100_000, discount_paise: 5_000, total_paise: 95_000 }),
    );
    expect(unexplained).toMatchObject({ code: "23514", constraint: "booking_discount_reason" });
    const stray = await insertRejection("booking", bookingRow(w, { discount_reason: "Festival offer" }));
    expect(stray).toMatchObject({ code: "23514", constraint: "booking_discount_reason" });
  });

  it("never lets a booking's list move, even through SQL", async () => {
    const error = await sqlRejection("UPDATE booking SET price_list_id = $2 WHERE id = $1", [
      w.bookingA1,
      w.priceLists[w.siteA2],
    ]);
    expect(error.message).toContain("(tried: price_list_id)");
  });
});

describe("payment plans and installments (spec 0011, AC-16)", () => {
  /** Booking A1's one row: ₹1,000 with payment A1's ₹500 applied. */
  async function rowOfA1(): Promise<{ id: string; booking_plan_id: string; paid_paise: string; status: string }> {
    const { rows } = await pool.query(
      "SELECT id, booking_plan_id, paid_paise, status FROM installment WHERE booking_id = $1",
      [w.bookingA1],
    );
    return rows[0];
  }

  const allocationSql = `INSERT INTO payment_allocation (tenant_id, site_id, payment_id, booking_id, installment_id,
      kind, amount_paise)
    VALUES ($1, $2, $3, $4, $5, 'installment', $6)`;

  it("gives the fixture booking its plan and applies its payment", async () => {
    expect(await rowOfA1()).toMatchObject({ paid_paise: "50000", status: "partially_paid" });
  });

  it("never changes or deletes an allocation", async () => {
    const updated = await sqlRejection("UPDATE payment_allocation SET amount_paise = 1 WHERE payment_id = $1", [
      w.paymentA1,
    ]);
    expect(updated.code).toBe("23001");
    expect(updated.message).toContain("payment_allocation_immutable");
    const deleted = await sqlRejection("DELETE FROM payment_allocation WHERE payment_id = $1", [w.paymentA1]);
    expect(deleted.message).toContain("payment_allocation_immutable");
  });

  it("refuses allocations above the payment's amount", async () => {
    const row = await rowOfA1();
    const error = await sqlRejection(allocationSql, [w.tenantA, w.siteA1, w.paymentA1, w.bookingA1, row.id, 1]);
    expect(error.code).toBe("23514");
    expect(error.message).toContain("payment_allocation_guard");
  });

  it("refuses an allocation into another site's booking", async () => {
    const other = await insert("booking", bookingRow(w));
    const { rows } = await pool.query("SELECT id FROM installment WHERE booking_id = $1", [other.id]);
    const error = await sqlRejection(allocationSql, [w.tenantA, w.siteA2, w.paymentA1, other.id, rows[0].id, 1]);
    expect(error.message).toContain("payment_allocation_guard");
    expect(error.message).toContain("another site");
  });

  it("refuses an allocation into another booking of the same site", async () => {
    const plot = await insert("plot", {
      tenant_id: w.tenantA,
      site_id: w.siteA1,
      number: "2",
      sort_order: 2,
      area_sqft: 480,
    });
    const other = await insert("booking", bookingRow(w, { site_id: w.siteA1, plot_id: plot.id }));
    const { rows } = await pool.query("SELECT id FROM installment WHERE booking_id = $1", [other.id]);
    const error = await sqlRejection(allocationSql, [w.tenantA, w.siteA1, w.paymentA1, other.id, rows[0].id, 1]);
    expect(error.message).toContain("payment_allocation_guard");
    expect(error.message).toContain("another booking");
  });

  it("refuses money on a superseded row, and a status that disagrees with the paid amount", async () => {
    const row = await rowOfA1();
    const superseded = await sqlRejection(
      "UPDATE installment SET status = 'superseded', ended_by_plan_id = booking_plan_id WHERE id = $1",
      [row.id],
    );
    expect(superseded).toMatchObject({ code: "23514", constraint: "installment_superseded_empty" });
    const wrong = await sqlRejection("UPDATE installment SET status = 'paid' WHERE id = $1", [row.id]);
    expect(wrong).toMatchObject({ code: "23514", constraint: "installment_status_matches_paid" });
  });

  it("freezes what an installment is, and its amount outside a plan change's close", async () => {
    const row = await rowOfA1();
    const seq = await sqlRejection("UPDATE installment SET seq = 9 WHERE id = $1", [row.id]);
    expect(seq.code).toBe("23001");
    expect(seq.message).toContain("(tried: seq)");
    const amount = await sqlRejection("UPDATE installment SET amount_paise = 90000 WHERE id = $1", [row.id]);
    expect(amount.message).toContain("installment_frozen: an amount changes only");
    const deleted = await sqlRejection("DELETE FROM installment WHERE id = $1", [row.id]);
    expect(deleted.message).toContain("installment_frozen");
  });

  it("never changes a plan's type, even by SQL", async () => {
    const { rows } = await pool.query(
      `INSERT INTO payment_plan (tenant_id, site_id, name, type, rules)
       VALUES ($1, $2, 'Full', 'full_payment', '{"discountBp": 0, "dueDays": 15}') RETURNING id`,
      [w.tenantA, w.siteA1],
    );
    const error = await sqlRejection("UPDATE payment_plan SET type = 'custom' WHERE id = $1", [rows[0].id]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain("payment_plan_type_frozen");
  });

  it("refuses a commit whose live rows do not add up to the payable", async () => {
    const row = await rowOfA1();
    const error = await sqlRejection(
      `INSERT INTO installment (tenant_id, site_id, booking_id, booking_plan_id, seq, kind, label, due_date, amount_paise)
       VALUES ($1, $2, $3, $4, 2, 'custom', 'Extra', current_date, 100)`,
      [w.tenantA, w.siteA1, w.bookingA1, row.booking_plan_id],
    );
    expect(error.code).toBe("23514");
    expect(error.message).toContain("live rows of 100100 paise for a payable of 100000");
  });

  it("refuses a paid amount that is not the row's allocations", async () => {
    const row = await rowOfA1();
    const error = await sqlRejection(
      "UPDATE installment SET paid_paise = 60000, status = 'partially_paid' WHERE id = $1",
      [row.id],
    );
    expect(error.message).toContain("installment_paid_matches");
  });

  it("refuses a fully paid booking that is still active", async () => {
    const row = await rowOfA1();
    const error = await rejection(() =>
      inTestTransaction(pool, async (client) => {
        const payment = await client.query(
          `INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, amount_paise,
             received_by, receipt_number, client_ref)
           VALUES ($1, $2, $3, $4, 'incoming', 'installment', 50000, 'staff', $5, $6) RETURNING id`,
          [w.tenantA, w.siteA1, w.customerA1, w.bookingA1, `R-${randomUUID()}`, randomUUID()],
        );
        const paymentId = (payment.rows[0] as { id: string }).id;
        await client.query(allocationSql, [w.tenantA, w.siteA1, paymentId, w.bookingA1, row.id, 50_000]);
        await client.query("UPDATE installment SET paid_paise = 100000, status = 'paid' WHERE id = $1", [row.id]);
      }),
    );
    expect(error.message).toContain("is active with 0 unpaid rows");
  });

  it("completes a booking whose rows are all paid", async () => {
    await insert("payment", paymentRow(w, { purpose: "installment" }));
    const { rows } = await pool.query("SELECT status FROM booking WHERE id = $1", [w.bookingA1]);
    expect(rows[0].status).toBe("completed");
  });

  it("refuses a payment on a planned booking that is not fully allocated", async () => {
    const error = await sqlRejection(
      `INSERT INTO payment (tenant_id, site_id, customer_id, booking_id, direction, purpose, amount_paise, received_by,
         receipt_number, client_ref)
       VALUES ($1, $2, $3, $4, 'incoming', 'installment', 100, 'staff', $5, $6)`,
      [w.tenantA, w.siteA1, w.customerA1, w.bookingA1, `R-${randomUUID()}`, randomUUID()],
    );
    expect(error.message).toContain("is not fully allocated");
  });

  it("refuses a new booking committed without a plan", async () => {
    const row = bookingRow(w);
    const columns = Object.keys(row);
    const error = await sqlRejection(
      `INSERT INTO booking (${columns.join(", ")}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
      Object.values(row),
    );
    expect(error.code).toBe("23514");
    expect(error.message).toContain("booking_has_plan");
  });

  it("refuses a second current plan for one booking", async () => {
    const error = await sqlRejection(
      `INSERT INTO booking_plan (tenant_id, site_id, booking_id, seq, source, plan_snapshot, starts_on, assigned_by,
         assigned_at)
       VALUES ($1, $2, $3, 2, 'custom_booking', '{"rows": []}', current_date, 'staff', now())`,
      [w.tenantA, w.siteA1, w.bookingA1],
    );
    expect(error).toMatchObject({ code: "23505", constraint: "booking_plan_one_current" });
  });

  it("freezes a plan given to a booking except its move to replaced", async () => {
    const row = await rowOfA1();
    const error = await sqlRejection("UPDATE booking_plan SET plan_discount_paise = 1 WHERE id = $1", [
      row.booking_plan_id,
    ]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain("booking_plan_frozen");
  });
});

describe("site profile and lifecycle (spec 0012, AC-3, AC-9, AC-13, AC-22)", () => {
  const setSite = (site: string, assignments: string, values: unknown[] = []) =>
    sqlRejection(`UPDATE site SET ${assignments} WHERE id = $1`, [site, ...values]);

  /** A Better Auth user, for the owner tests (its columns are camelCase). */
  async function insertUser(): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Owner', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
    return id;
  }

  const insertOwner = (
    client: { query(text: string, values?: unknown[]): Promise<unknown> },
    userId: string,
    sharePct: string,
  ) =>
    client.query("INSERT INTO site_owner (tenant_id, site_id, user_id, share_pct) VALUES ($1, $2, $3, $4)", [
      w.tenantA,
      w.siteA2,
      userId,
      sharePct,
    ]);

  it("lets the slug change only while the site is a draft", async () => {
    await pool.query("UPDATE site SET slug = $2 WHERE id = $1", [w.siteA2, `draft-${w.siteA2}`]);
    await pool.query("UPDATE site SET status = 'pre_launch' WHERE id = $1", [w.siteA2]);
    const error = await setSite(w.siteA2, "slug = $2", [`moved-${w.siteA2}`]);
    expect(error.code).toBe("23001");
    expect(error.message).toContain("site_slug_frozen");
  });

  it.each([
    ["address_state = 'gj'", "site_address_state_format"],
    ["address_state = 'GUJ'", "site_address_state_format"],
    ["address_pin = '012345'", "site_address_pin_format"],
    ["address_pin = '38233'", "site_address_pin_format"],
    ["lat = 23.0225", "site_location_pair"],
    ["lat = 91, lng = 72", "site_location_range"],
    ["lat = 23, lng = -181", "site_location_range"],
    ["total_area_sqft = 0", "site_total_area_positive"],
  ])("refuses %s", async (assignments, constraint) => {
    const error = await setSite(w.siteA2, assignments);
    expect(error).toMatchObject({ code: "23514", constraint });
  });

  it("accepts a full address and location", async () => {
    await pool.query(
      `UPDATE site SET address_state = 'GJ', address_pin = '382330', lat = 23.0225, lng = 72.5714, total_area_sqft = 120000.5
       WHERE id = $1`,
      [w.siteA2],
    );
    const { rows } = await pool.query("SELECT address_state FROM site WHERE id = $1", [w.siteA2]);
    expect(rows[0].address_state).toBe("GJ");
  });

  it("keeps one live approval per fixed kind, and a label exactly on the admin's own", async () => {
    const approval = { tenant_id: w.tenantA, site_id: w.siteA2 };
    const rera = await insert("site_approval", { ...approval, kind: "rera", number: "PR/GJ/1" });
    const second = await insertRejection("site_approval", { ...approval, kind: "rera", number: "PR/GJ/2" });
    expect(second).toMatchObject({ code: "23505", constraint: "site_approval_kind_key" });
    await pool.query("UPDATE site_approval SET deleted_at = now() WHERE id = $1", [rera.id]);
    await insert("site_approval", { ...approval, kind: "rera", number: "PR/GJ/2" });

    const unlabelled = await insertRejection("site_approval", { ...approval, kind: "other", number: "F-1" });
    expect(unlabelled).toMatchObject({ code: "23514", constraint: "site_approval_label_rule" });
    const labelledFixed = await insertRejection("site_approval", {
      ...approval,
      kind: "na_order",
      label: "NA",
      number: "1",
    });
    expect(labelledFixed).toMatchObject({ code: "23514", constraint: "site_approval_label_rule" });

    await insert("site_approval", { ...approval, kind: "other", label: "Fire NOC", number: "F-1" });
    const sameLabel = await insertRejection("site_approval", {
      ...approval,
      kind: "other",
      label: "Fire NOC",
      number: "F-2",
    });
    expect(sameLabel).toMatchObject({ code: "23505", constraint: "site_approval_label_key" });
  });

  it("refuses an expiry before the issue date", async () => {
    const error = await insertRejection("site_approval", {
      tenant_id: w.tenantA,
      site_id: w.siteA2,
      kind: "layout_approval",
      number: "L-1",
      issued_on: "2026-05-01",
      expires_on: "2026-04-30",
    });
    expect(error).toMatchObject({ code: "23514", constraint: "site_approval_dates" });
  });

  it("refuses a share of 0 or above 100", async () => {
    const userId = await insertUser();
    for (const share of ["0", "100.01"]) {
      const error = await rejection(() => insertOwner(pool, userId, share));
      expect(error).toMatchObject({ code: "23514", constraint: "site_owner_share_range" });
    }
  });

  it("refuses, at commit, live shares that do not total exactly 100.00", async () => {
    const [first, second] = [await insertUser(), await insertUser()];
    const error = await rejection(() =>
      inTestTransaction(pool, async (client) => {
        await insertOwner(client, first, "60.00");
        await insertOwner(client, second, "39.99");
      }),
    );
    expect(error.code).toBe("23514");
    expect(error.message).toContain("site_owner_shares_total");
  });

  it("commits shares totalling 100.00, and lets the last owners go together", async () => {
    const [first, second] = [await insertUser(), await insertUser()];
    await inTestTransaction(pool, async (client) => {
      await insertOwner(client, first, "60.00");
      await insertOwner(client, second, "40.00");
    });
    const lone = await rejection(() =>
      pool.query("UPDATE site_owner SET deleted_at = now() WHERE user_id = $1", [first]),
    );
    expect(lone.message).toContain("site_owner_shares_total");
    await pool.query("UPDATE site_owner SET deleted_at = now() WHERE site_id = $1", [w.siteA2]);
  });

  it("moves a Sold out site to Launched when a plot turns Available, and leaves other sites alone", async () => {
    await pool.query(
      "UPDATE plot SET status = 'blocked', blocked_reason = 'Survey', status_before_block = 'available' WHERE id = $1",
      [w.plotA2],
    );
    await pool.query("UPDATE site SET status = 'sold_out' WHERE id = ANY($1)", [[w.siteA1, w.siteA2]]);
    await pool.query(
      "UPDATE plot SET status = 'available', blocked_reason = NULL, status_before_block = NULL WHERE id = $1",
      [w.plotA2],
    );
    const { rows } = await pool.query(
      "SELECT id, status, status_changed_at > now() - interval '1 minute' AS fresh FROM site WHERE id = ANY($1)",
      [[w.siteA1, w.siteA2]],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(w.siteA2)).toMatchObject({ status: "launched", fresh: true });
    expect(byId.get(w.siteA1)).toMatchObject({ status: "sold_out" });
  });

  it("moves a Sold out site to Launched when a new Available plot is added", async () => {
    await pool.query("UPDATE plot SET status = 'held' WHERE id = $1", [w.plotA2]);
    await pool.query("UPDATE site SET status = 'sold_out' WHERE id = $1", [w.siteA2]);
    await insert("plot", { tenant_id: w.tenantA, site_id: w.siteA2, number: "2", sort_order: 2, area_sqft: 480 });
    const { rows } = await pool.query("SELECT status FROM site WHERE id = $1", [w.siteA2]);
    expect(rows[0].status).toBe("launched");
  });

  it("skips a Sold out site another transaction holds, leaving it for the sweep", async () => {
    await pool.query("UPDATE plot SET status = 'held' WHERE id = $1", [w.plotA2]);
    await pool.query("UPDATE site SET status = 'sold_out' WHERE id = $1", [w.siteA2]);
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM site WHERE id = $1 FOR SHARE", [w.siteA2]);
      // The freeing transaction holds the site FOR SHARE too, as a hold release does; it must not wait.
      await inTestTransaction(pool, async (client) => {
        await client.query("SELECT id FROM site WHERE id = $1 FOR SHARE", [w.siteA2]);
        await client.query("UPDATE plot SET status = 'available' WHERE id = $1", [w.plotA2]);
      });
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    const { rows } = await pool.query("SELECT status FROM site WHERE id = $1", [w.siteA2]);
    expect(rows[0].status).toBe("sold_out");
  });
});
