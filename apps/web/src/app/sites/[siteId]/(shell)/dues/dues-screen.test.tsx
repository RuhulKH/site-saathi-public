import type { AppRouter } from "@site-saathi/api/routers/index";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { inferRouterOutputs } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { DuesScreen } from "./dues-screen";

type DuesPage = inferRouterOutputs<AppRouter>["dues"]["list"];
type DuesRow = DuesPage["rows"][number];

const SITE = IDS.site;
const rupees = (value: number) => BigInt(value) * 100n;

const row = (overrides: Partial<DuesRow> = {}): DuesRow => ({
  kind: "down_payment",
  installmentId: IDS.installment,
  dueDate: "2027-02-07",
  daysOverdue: 3,
  leftPaise: rupees(3_99_000),
  booking: { id: IDS.booking, number: "AP-B-0007" },
  plot: { number: "12" },
  buyer: { name: "Asha Patel", mobile: "9876543210" },
  stageName: null,
  ...overrides,
});

const page = (rows: DuesRow[], more: Partial<DuesPage> = {}): DuesPage => ({
  rows,
  totals: { count: rows.length, leftPaise: rows.reduce((sum, item) => sum + item.leftPaise, 0n) },
  nextCursor: null,
  today: "2027-02-10",
  ...more,
});

function renderDues(list: Handler) {
  const api = fakeApi({ "dues.list": list });
  renderWithApi(<DuesScreen siteId={SITE} />, api.link);
  return api;
}

describe("DuesScreen (spec 0011, AC-14, AC-15)", () => {
  it("opens on Overdue with each row's days overdue, the totals line, and a link to the booking", async () => {
    const api = renderDues(() => page([row()]));

    const table = await screen.findByRole("table", { name: "Dues" });
    const cells = within(table);
    expect(cells.getByRole("rowheader", { name: /Asha Patel/ })).toBeInTheDocument();
    expect(cells.getByText("3 days")).toBeInTheDocument();
    expect(cells.getByText("Down payment")).toBeInTheDocument();
    expect(cells.getByRole("link", { name: "AP-B-0007" })).toHaveAttribute(
      "href",
      `/sites/${SITE}/bookings/${IDS.booking}`,
    );
    expect(screen.getByText("1 installment, ₹3,99,000 left")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Overdue", pressed: true })).toBeInTheDocument();
    expect(api.inputsOf("dues.list")).toEqual([{ siteId: SITE, filter: "overdue", direction: "forward" }]);
  });

  it("switches filters, says when one is empty, and shows a stage row as awaiting its stage", async () => {
    const user = userEvent.setup();
    const awaiting = row({
      kind: "plan_row",
      label: "Wall done",
      dueDate: null,
      daysOverdue: null,
      stageName: "Boundary wall",
    });
    const api = renderDues((input: { filter: string }) =>
      input.filter === "awaiting_stage" ? page([awaiting]) : page([]),
    );

    expect(await screen.findByRole("heading", { name: "Nothing is overdue" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Due in 7 days" }));
    expect(await screen.findByRole("heading", { name: "Nothing falls due in the next 7 days" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Awaiting a stage" }));
    const table = await screen.findByRole("table", { name: "Dues" });
    expect(within(table).getByText("Awaiting Boundary wall")).toBeInTheDocument();
    expect(within(table).getByText("Wall done")).toBeInTheDocument();
    expect(within(table).getByText("Not overdue")).toBeInTheDocument();
    expect(api.inputsOf("dues.list").map((input) => (input as { filter: string }).filter)).toEqual([
      "overdue",
      "next_7_days",
      "awaiting_stage",
    ]);
  });

  it("searches with the typed text, and says when nothing matches", async () => {
    const user = userEvent.setup();
    const api = renderDues((input: { q?: string }) => (input.q ? page([]) : page([row()])));

    await screen.findByRole("table", { name: "Dues" });
    await user.type(screen.getByRole("searchbox", { name: "Search dues" }), "ravi");
    expect(await screen.findByRole("heading", { name: "No dues match" })).toBeInTheDocument();
    expect(api.inputsOf("dues.list").at(-1)).toEqual({
      siteId: SITE,
      filter: "overdue",
      q: "ravi",
      direction: "forward",
    });
  });

  it("loads the next page from the cursor, keeping the rows already shown", async () => {
    const user = userEvent.setup();
    const cursor = { kind: "dated" as const, dueDate: "2027-02-07", id: IDS.installment };
    const second = row({
      installmentId: "01a17293-46c8-7292-99f1-495712c09802",
      kind: "monthly",
      number: 1,
      count: 24,
      dueDate: "2027-02-08",
      daysOverdue: 2,
      leftPaise: rupees(56_250),
    });
    const api = renderDues((input: { cursor?: unknown }) =>
      input.cursor
        ? page([second], { totals: { count: 2, leftPaise: rupees(4_55_250) } })
        : page([row()], { nextCursor: cursor, totals: { count: 2, leftPaise: rupees(4_55_250) } }),
    );

    await user.click(await screen.findByRole("button", { name: "Load more" }));
    const table = screen.getByRole("table", { name: "Dues" });
    await waitFor(() => expect(within(table).getByText("Installment 1 of 24")).toBeInTheDocument());
    expect(within(table).getByText("Down payment")).toBeInTheDocument();
    expect(screen.getByText("2 installments, ₹4,55,250 left")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(api.inputsOf("dues.list").at(-1)).toEqual({ siteId: SITE, filter: "overdue", cursor, direction: "forward" });
  });
});
