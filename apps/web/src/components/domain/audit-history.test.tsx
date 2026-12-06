import type { AppRouter } from "@site-saathi/api/routers/index";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTRPCClient, TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { describe, expect, it } from "vitest";

import type { AuditHistoryPage } from "@/lib/server-api";
import { renderWithIntl } from "@/test/intl";
import { TRPCProvider } from "@/utils/trpc";

import { AuditEntryItem, AuditHistory, type AuditHistoryEntry } from "./audit-history";

const SITE = "01a17293-46c8-7292-99f1-495712c09227";
const PLOT = "01a17293-46c8-7292-99f1-495712c09228";

function entry(overrides: Partial<AuditHistoryEntry> = {}): AuditHistoryEntry {
  return {
    id: `entry-${Math.random()}`,
    seq: "12",
    recordedAt: new Date("2026-10-24T10:15:00.000Z"),
    kind: "row_change",
    entityType: "plot",
    entityId: PLOT,
    op: "update",
    action: "plot.hold",
    outcome: "success",
    reason: null,
    actor: { type: "user", id: "u-staff", name: "Sample Site Staff", superAdmin: false },
    subject: null,
    changes: [{ field: "status", before: "available", after: "held" }],
    ...overrides,
  };
}

const renderEntry = (value: AuditHistoryEntry) =>
  renderWithIntl(
    <ol>
      <AuditEntryItem entry={value} />
    </ol>,
  );

/** The words beside a field's label in the "What changed" list. */
const lineOf = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling as HTMLElement;

describe("AuditEntryItem (AC-10)", () => {
  it("shows who, when, what, and why, with the change in words", () => {
    renderEntry(entry());

    expect(screen.getByRole("heading", { level: 3, name: "Plot changed" })).toBeInTheDocument();
    expect(screen.getByText("Sample Site Staff")).toBeInTheDocument();
    expect(screen.getByText("24 Oct 2026, 3:45 PM")).toBeInTheDocument();
    expect(screen.getByText("Action: Hold plot")).toBeInTheDocument();
    const status = lineOf("Status");
    expect(within(status).getByText("Available")).toBeInTheDocument();
    expect(within(status).getByText("Held")).toBeInTheDocument();
    expect(status).toHaveTextContent(/Available changed to .*Held/);
  });

  it("names a system job, a database login, an unknown writer, and a removed user", () => {
    const { unmount } = renderEntry(
      entry({ actor: { type: "system", id: "script:seed", name: null, superAdmin: false } }),
    );
    expect(screen.getByText("System (script:seed)")).toBeInTheDocument();
    unmount();

    renderEntry(entry({ actor: { type: "database", id: "postgres", name: null, superAdmin: false } }));
    expect(screen.getByText("Database login (postgres)")).toBeInTheDocument();
    renderEntry(entry({ actor: { type: "unknown", id: null, name: null, superAdmin: false } }));
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    renderEntry(entry({ actor: { type: "user", id: "gone", name: null, superAdmin: false } }));
    expect(screen.getByText("A removed user")).toBeInTheDocument();
  });

  it("badges a super admin and shows the reason", () => {
    renderEntry(
      entry({
        actor: { type: "user", id: "u-super", name: "Sample Super Admin", superAdmin: true },
        reason: "buyer asked",
      }),
    );

    expect(screen.getByText("Super admin")).toBeInTheDocument();
    expect(screen.getByText("Reason: buyer asked")).toBeInTheDocument();
  });

  it("lists an insert's set fields through the formatters, hiding technical and unset fields", () => {
    renderEntry(
      entry({
        entityType: "booking",
        op: "insert",
        action: "booking.create",
        changes: [
          { field: "id", before: null, after: "b-1" },
          { field: "tenant_id", before: null, after: "t-1" },
          { field: "number", before: null, after: "B-7" },
          { field: "status", before: null, after: "pending_approval" },
          { field: "total_paise", before: null, after: 125_000_000 },
          { field: "booked_at", before: null, after: "2026-10-24T10:15:00+00:00" },
          { field: "price_snapshot", before: null, after: { base: 1 } },
          { field: "cancelled_at", before: null, after: null },
        ],
      }),
    );

    expect(screen.getByRole("heading", { level: 3, name: "Booking created" })).toBeInTheDocument();
    expect(lineOf("Booking number")).toHaveTextContent("B-7");
    expect(lineOf("Status")).toHaveTextContent("Waiting for approval");
    expect(lineOf("Total price")).toHaveTextContent("₹12,50,000");
    expect(lineOf("Booked at")).toHaveTextContent("24 Oct 2026, 3:45 PM");
    expect(lineOf("Price details")).toHaveTextContent("details changed");
    expect(screen.queryByText("Cancelled at")).not.toBeInTheDocument();
    expect(screen.queryByText("tenant_id")).not.toBeInTheDocument();
    expect(screen.queryByText("b-1")).not.toBeInTheDocument();
  });

  it("falls back to the column name and the raw value, and words lists, booleans, and unset values", () => {
    renderEntry(
      entry({
        changes: [
          { field: "survey_code", before: null, after: "S-1" },
          { field: "facing", before: "zz", after: "ne" },
          { field: "tags", before: [], after: ["corner", "park"] },
          { field: "is_corner", before: false, after: true },
        ],
      }),
    );

    expect(lineOf("survey_code")).toHaveTextContent("not set changed to S-1");
    expect(lineOf("Facing")).toHaveTextContent("zz changed to North east");
    expect(lineOf("Tags")).toHaveTextContent("not set changed to corner, park");
    expect(lineOf("Corner plot")).toHaveTextContent("No changed to Yes");
  });

  it("reads a soft delete as one Removed line, and clearing it as Restored", () => {
    const removal = [
      { field: "deleted_at", before: null, after: "2026-10-24T10:15:00+00:00" },
      { field: "deleted_by", before: null, after: "u-admin" },
    ];
    const { unmount } = renderEntry(entry({ action: "site.edit", changes: removal }));
    expect(screen.getByText("Removed")).toBeInTheDocument();
    expect(screen.queryByRole("term")).not.toBeInTheDocument();
    unmount();

    renderEntry(entry({ changes: [{ field: "deleted_at", before: "2026-10-24T10:15:00+00:00", after: null }] }));
    expect(screen.getByText("Restored")).toBeInTheDocument();
  });

  it("titles events by their action, and names an unknown action", () => {
    const { unmount } = renderEntry(
      entry({
        kind: "event",
        op: null,
        action: "receipt.reprinted",
        entityType: "payment",
        changes: [],
        reason: "buyer lost it",
      }),
    );
    expect(screen.getByRole("heading", { level: 3, name: "Receipt reprinted" })).toBeInTheDocument();
    expect(screen.queryByText(/^Action:/)).not.toBeInTheDocument();
    unmount();

    renderEntry(entry({ action: "plot.repaint" }));
    expect(screen.getByText("Action: Other action (plot.repaint)")).toBeInTheDocument();
  });
});

describe("a site's entries (spec 0013)", () => {
  it("words a status move with its reason, and the state by name", () => {
    const { unmount } = renderEntry(
      entry({
        entityType: "site",
        action: "site.change_status",
        reason: "Wrong price list",
        changes: [
          { field: "status", before: "launched", after: "pre_launch" },
          { field: "status_changed_at", before: "2026-11-25T05:00:00+00:00", after: "2026-11-26T05:00:00+00:00" },
        ],
      }),
    );
    expect(screen.getByRole("heading", { level: 3, name: "Site changed" })).toBeInTheDocument();
    expect(screen.getByText("Action: Change site status")).toBeInTheDocument();
    expect(screen.getByText("Reason: Wrong price list")).toBeInTheDocument();
    expect(lineOf("Status")).toHaveTextContent(/Launched changed to .*Pre launch/);
    expect(screen.queryByText("status_changed_at")).not.toBeInTheDocument();
    unmount();

    renderEntry(
      entry({
        entityType: "site",
        action: "site.update_profile",
        changes: [{ field: "address_state", before: null, after: "GJ" }],
      }),
    );
    expect(lineOf("State")).toHaveTextContent(/not set changed to .*Gujarat/);
  });

  it("names the approval, by kind or its own label, with its dates as days", () => {
    const { unmount } = renderEntry(
      entry({
        entityType: "site_approval",
        op: "insert",
        action: "site.set_approvals",
        subject: { type: "approval", kind: "rera", label: null },
        changes: [
          { field: "kind", before: null, after: "rera" },
          { field: "number", before: null, after: "PR/GJ/1" },
          { field: "expires_on", before: null, after: "2031-11-25" },
        ],
      }),
    );
    expect(screen.getByRole("heading", { level: 3, name: "Approval added" })).toBeInTheDocument();
    expect(screen.getByText("Approval: RERA")).toBeInTheDocument();
    expect(lineOf("Number")).toHaveTextContent("PR/GJ/1");
    expect(lineOf("Expires")).toHaveTextContent("25 Nov 2031");
    // The subject line says the kind, so it is not listed again.
    expect(screen.queryByText("kind", { selector: "dt" })).not.toBeInTheDocument();
    unmount();

    renderEntry(
      entry({
        entityType: "site_approval",
        action: "site.set_approvals",
        subject: { type: "approval", kind: "other", label: "Fire NOC" },
        changes: [{ field: "number", before: "F-1", after: "F-2" }],
      }),
    );
    expect(screen.getByRole("heading", { level: 3, name: "Approval changed" })).toBeInTheDocument();
    expect(screen.getByText("Approval: Fire NOC")).toBeInTheDocument();
  });

  it("names the owner, or a removed user, and hides their id", () => {
    const { unmount } = renderEntry(
      entry({
        entityType: "site_owner",
        op: "insert",
        action: "site.set_owners",
        subject: { type: "owner", name: "Sample Partner" },
        changes: [
          { field: "user_id", before: null, after: "u-partner" },
          { field: "share_pct", before: null, after: 40 },
          { field: "can_approve_reserved", before: null, after: true },
        ],
      }),
    );
    expect(screen.getByRole("heading", { level: 3, name: "Owner added" })).toBeInTheDocument();
    expect(screen.getByText("Owner: Sample Partner")).toBeInTheDocument();
    expect(lineOf("Share (%)")).toHaveTextContent("40");
    expect(lineOf("Can approve reserved plot requests")).toHaveTextContent("Yes");
    expect(screen.queryByText("u-partner")).not.toBeInTheDocument();
    unmount();

    renderEntry(
      entry({
        entityType: "site_owner",
        action: "site.set_owners",
        subject: { type: "owner", name: null },
        changes: [{ field: "share_pct", before: 60, after: 50 }],
      }),
    );
    expect(screen.getByText("Owner: A removed user")).toBeInTheDocument();
  });
});

// Spec 0015, AC-17: a plot's allocation entries in words, with the broker and who ended each.
describe("AuditEntryItem, a broker allocation", () => {
  it("names the broker and says the mode and expiry in words, never the broker's id", () => {
    renderEntry(
      entry({
        entityType: "broker_allocation",
        op: "insert",
        action: "plot.assign_broker",
        subject: { type: "allocation", broker: "Broker Two", endedBy: null },
        changes: [
          { field: "broker_id", before: null, after: "u-broker-2" },
          { field: "exclusive", before: null, after: true },
          { field: "expires_at", before: null, after: "2026-12-05T12:30:00.000Z" },
        ],
      }),
    );

    expect(screen.getByRole("heading", { level: 3, name: "Broker allocation added" })).toBeInTheDocument();
    expect(screen.getByText("Broker allocation: Broker Two")).toBeInTheDocument();
    expect(lineOf("Mode")).toHaveTextContent("Exclusive");
    expect(lineOf("Expires")).toHaveTextContent("5 Dec 2026, 6:00 PM");
    expect(screen.queryByText("u-broker-2")).not.toBeInTheDocument();
  });

  it("says why it ended and that the system ended an expired one, on the entry that ended it", () => {
    renderEntry(
      entry({
        entityType: "broker_allocation",
        action: "allocation.expire",
        actor: { type: "system", id: "job:maintenance:sweep", name: null, superAdmin: false },
        subject: { type: "allocation", broker: "Broker Two", endedBy: "system" },
        changes: [
          { field: "ended_at", before: null, after: "2026-12-05T12:31:00.000Z" },
          { field: "end_reason", before: null, after: "expired" },
        ],
      }),
    );

    expect(screen.getByText("Ended by the system")).toBeInTheDocument();
    expect(lineOf("Why it ended")).toHaveTextContent("Expired");
    expect(screen.getByText("Action: Allocation expiry")).toBeInTheDocument();
  });

  it("names the admin who ended one, and leaves the ender off an earlier entry", () => {
    renderEntry(
      entry({
        entityType: "broker_allocation",
        action: "plot.assign_broker",
        subject: { type: "allocation", broker: "Broker One", endedBy: { name: "Sample Admin" } },
        changes: [
          { field: "end_reason", before: null, after: "replaced" },
          { field: "ended_by", before: null, after: "u-admin" },
        ],
      }),
    );
    expect(screen.getByText("Ended by Sample Admin")).toBeInTheDocument();
    expect(lineOf("Why it ended")).toHaveTextContent("Given to another broker");
    expect(screen.queryByText("u-admin")).not.toBeInTheDocument();
  });
});

type Answer = AuditHistoryPage | Error;

/** A tRPC client whose server answers `audit.history` from `pages`, keyed by the cursor sent. */
function renderHistory(pages: Record<string, Answer>) {
  const requests: unknown[] = [];
  const server: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable((observer) => {
        requests.push(op.input);
        const answer = pages[(op.input as { cursor?: string }).cursor ?? "first"];
        if (!answer || answer instanceof Error) {
          observer.error(TRPCClientError.from(answer ?? new Error("no page")));
          return;
        }
        observer.next({ result: { type: "data", data: answer } });
        observer.complete();
      });
  const trpcClient = createTRPCClient<AppRouter>({ links: [server] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithIntl(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <AuditHistory siteId={SITE} entityType="plot" entityId={PLOT} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
  return { requests };
}

const record = { entityType: "plot" as const, id: PLOT, label: "45", deleted: false };

describe("AuditHistory (AC-9, AC-10)", () => {
  it("names the record, lists entries newest first, and loads older pages by cursor", async () => {
    const { requests } = renderHistory({
      first: { record, entries: [entry({ seq: "3" }), entry({ seq: "2", action: "plot.reserve" })], nextCursor: "2" },
      "2": { record, entries: [entry({ seq: "1", op: "insert", action: null, changes: [] })], nextCursor: null },
    });

    expect(await screen.findByRole("heading", { level: 2, name: "Plot 45" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "History entries, newest first" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("2 entries shown")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Load older entries" }));

    expect(await screen.findByRole("heading", { level: 3, name: "Plot added" })).toBeInTheDocument();
    expect(screen.getByText("That is the whole history. Nothing is older.")).toBeInTheDocument();
    expect(requests).toEqual([
      expect.objectContaining({ siteId: SITE, entityType: "plot", entityId: PLOT }),
      expect.objectContaining({ cursor: "2" }),
    ]);
  });

  it("keeps the entries already shown when an older page fails to load", async () => {
    renderHistory({
      first: { record, entries: [entry({ seq: "3" })], nextCursor: "3" },
      "3": new Error("offline"),
    });

    await userEvent.click(await screen.findByRole("button", { name: "Load older entries" }));

    expect(await screen.findByRole("button", { name: "Load older entries" })).toBeEnabled();
    expect(screen.getByRole("heading", { level: 3, name: "Plot changed" })).toBeInTheDocument();
    expect(screen.queryByText("History did not load")).not.toBeInTheDocument();
  });

  it("marks a removed record", async () => {
    renderHistory({ first: { record: { ...record, deleted: true }, entries: [entry()], nextCursor: null } });

    expect(await screen.findByRole("heading", { level: 2, name: "Plot 45 Removed" })).toBeInTheDocument();
  });

  it("shows an empty state when the record has no entries yet", async () => {
    renderHistory({ first: { record, entries: [], nextCursor: null } });

    expect(await screen.findByRole("heading", { name: "No history yet" })).toBeInTheDocument();
  });

  it("shows a loading state, then an error with a retry", async () => {
    renderHistory({ first: new Error("offline") });

    expect(screen.getByRole("status")).toHaveTextContent("Loading history…");
    expect(await screen.findByText("History did not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
