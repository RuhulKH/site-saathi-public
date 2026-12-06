import { PLOT_STATUSES, type PlotStatus } from "@site-saathi/ui/lib/plot-status";

import type { AuditHistoryEntry } from "@/components/domain/audit-history";
import type { AuditHistoryPage } from "@/lib/server-api";

// Sample records for the development gallery. These are data, not UI copy; real records come
// from #3 (data model), #7 (bookings), and #15 (site profile).

export type SampleBooking = {
  id: string;
  plot: string;
  buyer: string;
  status: PlotStatus;
  totalPaise: bigint;
  paidPaise: bigint;
  bookedAt: string;
};

export const SAMPLE_BOOKINGS: SampleBooking[] = [
  {
    id: "b1",
    plot: "45",
    buyer: "Suresh Patel",
    status: "booked",
    totalPaise: 1_356_000_00n,
    paidPaise: 1_00_000_00n,
    bookedAt: "2026-10-24T15:45:00+05:30",
  },
  {
    id: "b2",
    plot: "46",
    buyer: "Meena Joshi",
    status: "held",
    totalPaise: 1_380_000_00n,
    paidPaise: 0n,
    bookedAt: "2026-10-24T16:10:00+05:30",
  },
  {
    id: "b3",
    plot: "12",
    buyer: "Ramesh Desai",
    status: "booked",
    totalPaise: 1_300_000_00n,
    paidPaise: 3_25_000_00n,
    bookedAt: "2026-10-23T11:05:00+05:30",
  },
  {
    id: "b4",
    plot: "108",
    buyer: "Ayesha Khan",
    status: "reserved",
    totalPaise: 1_450_000_00n,
    paidPaise: 50_000_00n,
    bookedAt: "2026-10-22T09:30:00+05:30",
  },
  {
    id: "b5",
    plot: "7",
    buyer: "Harpreet Singh Bhatia Kaur",
    status: "owner_share",
    totalPaise: 1_800_000_00n,
    paidPaise: 0n,
    bookedAt: "2026-09-05T00:00:00+05:30",
  },
];

export const SAMPLE_BUYERS = [
  { id: "u1", name: "Suresh Patel", phone: "9876543210", plot: { number: "45", status: "booked" as const } },
  { id: "u2", name: "Meena Joshi", phone: "+919898012345", plot: { number: "46", status: "held" as const } },
  { id: "u3", name: "अनिल शर्मा", phone: "9123456780", plot: { number: "12", status: "booked" as const } },
  { id: "u4", name: "Kavya", phone: "7012345678" },
];

export const SAMPLE_COUNTS: Record<PlotStatus, number> = {
  available: 118,
  held: 6,
  booked: 52,
  reserved: 8,
  owner_share: 10,
  not_for_sale: 4,
  blocked: 2,
};

export const SAMPLE_PLOTS = PLOT_STATUSES.map((status, index) => ({
  number: String([1, 33, 45, 108, 7, 150, 199][index]),
  status,
  areaSqFt: [1200, 1350.5, 1500, 2400, 1800, 960, 1200][index]!,
  pricePaise: [
    1_250_000_00n,
    1_356_000_00n,
    1_500_000_00n,
    1_25_00_000_00n,
    1_800_000_00n,
    9_60_000_00n,
    1_200_000_00n,
  ][index]!,
}));

/** 500 plots with a launch day spread of statuses, deterministic so renders match. */
export const FIVE_HUNDRED_PLOTS = Array.from({ length: 500 }, (_, index) => {
  const roll = (index * 37 + 11) % 100;
  const status: PlotStatus =
    roll < 55
      ? "available"
      : roll < 75
        ? "booked"
        : roll < 83
          ? "held"
          : roll < 89
            ? "reserved"
            : roll < 95
              ? "owner_share"
              : roll < 98
                ? "not_for_sale"
                : "blocked";
  return { number: String(index + 1), status };
});

export const SAMPLE_RECEIPT = {
  copy: "original" as const,
  receiptNumber: "SE/2026-27/01042",
  bookingNumber: "SE-B-0412",
  issuedAt: "2026-10-24T15:45:00+05:30",
  amountPaise: 1_00_000_00n,
  buyer: { name: "Suresh Patel", phone: "9876543210" },
  plot: {
    number: "45",
    status: "booked" as const,
    areaSqFt: 1200,
    description: "East facing corner plot on the 30 ft main road, next to the garden, block B, survey number 214/2",
  },
  receivedBy: "Priya Mehta, counter 2",
  site: {
    name: "Sai Enclave",
    address: {
      line: "Survey 214, Nana Chiloda Ring Road, near Dehgam Circle",
      locality: "Nana Chiloda",
      taluka: "Daskroi",
      district: "Ahmedabad",
      state: "GJ",
      pin: "382330",
    },
    rera: "PR/GJ/AHMEDABAD/DASKROI/AUDA/RAA12345/241026",
  },
  // Spec 0010, AC-16: every price line, so the longest receipt still shows on one A5 page.
  price: { listPricePaise: 13_80_000_00n, discountPaise: 50_000_00n, totalPaise: 13_30_000_00n },
};

/** A plot's history (spec 0006): two pages of entries as `audit.history` returns them, newest first. */
const SAMPLE_PLOT_ID = "019a2b3c-0000-7000-8000-000000000045";
const sampleEntry = (
  entry: Omit<AuditHistoryEntry, "outcome" | "entityId" | "reason" | "subject"> & Partial<AuditHistoryEntry>,
): AuditHistoryEntry => ({
  outcome: "success",
  entityId: SAMPLE_PLOT_ID,
  reason: null,
  subject: null,
  ...entry,
});
const STAFF = { type: "user", id: "u-staff", name: "Sample Site Staff", superAdmin: false } as const;
const ADMIN = { type: "user", id: "u-admin", name: "Sample Builder Admin", superAdmin: false } as const;

export const SAMPLE_HISTORY_RECORD: AuditHistoryPage["record"] = {
  entityType: "plot",
  id: SAMPLE_PLOT_ID,
  label: "45",
  deleted: false,
};

export const SAMPLE_HISTORY_PAGES: AuditHistoryEntry[][] = [
  [
    sampleEntry({
      id: "h7",
      seq: "907",
      recordedAt: new Date("2026-10-24T16:12:00+05:30"),
      kind: "event",
      entityType: "plot",
      op: null,
      action: "audit.viewed",
      actor: ADMIN,
      changes: [],
    }),
    sampleEntry({
      id: "h6",
      seq: "906",
      recordedAt: new Date("2026-10-24T15:45:00+05:30"),
      kind: "row_change",
      entityType: "booking",
      entityId: "019a2b3c-0000-7000-8000-0000000000b1",
      op: "insert",
      action: "booking.create",
      actor: STAFF,
      changes: [
        { field: "number", before: null, after: "B-2026-0012" },
        { field: "status", before: null, after: "active" },
        { field: "total_paise", before: null, after: 135_600_000 },
        { field: "discount_paise", before: null, after: 0 },
        { field: "booked_at", before: null, after: "2026-10-24T10:15:00.000+00:00" },
        { field: "id", before: null, after: "019a2b3c-0000-7000-8000-0000000000b1" },
      ],
    }),
    sampleEntry({
      id: "h5",
      seq: "905",
      recordedAt: new Date("2026-10-24T15:44:10+05:30"),
      kind: "row_change",
      entityType: "plot",
      op: "update",
      action: "plot.hold",
      actor: STAFF,
      changes: [{ field: "status", before: "available", after: "held" }],
    }),
    sampleEntry({
      id: "h4",
      seq: "880",
      recordedAt: new Date("2026-10-23T11:05:00+05:30"),
      kind: "row_change",
      entityType: "plot",
      op: "update",
      action: "plot.reserve",
      reason: "VIP buyer chose another plot",
      actor: { type: "user", id: "u-super", name: "Sample Super Admin", superAdmin: true },
      changes: [
        { field: "reserved_reason", before: "vip", after: null },
        { field: "status", before: "reserved", after: "available" },
      ],
    }),
    sampleEntry({
      id: "h3",
      seq: "812",
      recordedAt: new Date("2026-10-20T09:30:00+05:30"),
      kind: "row_change",
      entityType: "plot",
      op: "update",
      action: "plot.reserve",
      actor: ADMIN,
      changes: [
        { field: "reserved_reason", before: null, after: "vip" },
        { field: "status", before: "available", after: "reserved" },
      ],
    }),
  ],
  [
    sampleEntry({
      id: "h2",
      seq: "45",
      recordedAt: new Date("2026-10-12T18:20:00+05:30"),
      kind: "row_change",
      entityType: "plot",
      op: "update",
      action: null,
      actor: { type: "database", id: "postgres", name: null, superAdmin: false },
      changes: [{ field: "tags", before: [], after: ["corner", "park facing"] }],
    }),
    sampleEntry({
      id: "h1",
      seq: "12",
      recordedAt: new Date("2026-10-12T10:00:00+05:30"),
      kind: "row_change",
      entityType: "plot",
      op: "insert",
      action: "script:seed",
      actor: { type: "system", id: "script:seed", name: null, superAdmin: false },
      changes: [
        { field: "number", before: null, after: "45" },
        { field: "area_sqft", before: null, after: 480 },
        { field: "width_ft", before: null, after: 12 },
        { field: "depth_ft", before: null, after: 40 },
        { field: "facing", before: null, after: "ne" },
        { field: "is_corner", before: null, after: true },
        { field: "status", before: null, after: "available" },
        { field: "status_version", before: null, after: 0 },
        { field: "reserved_note", before: null, after: null },
      ],
    }),
  ],
];
