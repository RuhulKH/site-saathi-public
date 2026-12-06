import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { DataTable, dataTableColumns } from "./data-table";

type Booking = { id: string; plot: string; buyer: string; amount: number; ref: string };

const helper = dataTableColumns<Booking>();
const columns = helper.columns([
  helper.accessor("plot", { header: "Plot", sortFn: "alphanumeric", meta: { label: "Plot", mobile: "meta" } }),
  helper.accessor("buyer", { header: "Buyer", sortFn: "text", meta: { label: "Buyer", mobile: "title" } }),
  helper.accessor("amount", {
    header: "Amount",
    sortFn: "basic",
    meta: { label: "Amount", mobile: "meta", numeric: true },
  }),
  helper.accessor("ref", { header: "Ref", enableSorting: false, meta: { label: "Ref", mobile: "hidden" } }),
]);

const BOOKINGS: Booking[] = [
  { id: "b1", plot: "12", buyer: "Asha Verma", amount: 300, ref: "R-1" },
  { id: "b2", plot: "2", buyer: "Kavya Shah", amount: 100, ref: "R-2" },
  { id: "b3", plot: "45", buyer: "Ravi Patel", amount: 200, ref: "R-3" },
];

function renderTable(props: Partial<React.ComponentProps<typeof DataTable<Booking>>> = {}) {
  return render(
    <DataTable
      columns={columns}
      data={BOOKINGS}
      getRowId={(row) => row.id}
      caption="Recent bookings"
      sortLabel="Sort by"
      sortOptionLabel={(label, direction) => `${label}, ${direction === "asc" ? "lowest" : "highest"} first`}
      empty={<p>No bookings yet</p>}
      error={<p role="alert">Bookings did not load</p>}
      {...props}
    />,
  );
}

const table = () => screen.getByRole("table", { name: "Recent bookings" });
const bodyRows = () => within(table()).getAllByRole("row").slice(1);
const buyersInTable = () => bodyRows().map((row) => within(row).getAllByRole("cell")[1]!.textContent);

describe("DataTable, wide table", () => {
  it("names the table by its caption and shows one row per item", () => {
    renderTable();

    expect(
      within(table())
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Plot", "Buyer", "Amount", "Ref"]);
    expect(bodyRows()).toHaveLength(3);
  });

  it("sorts by a column header, then flips the direction, and says so with aria-sort", async () => {
    const user = userEvent.setup();
    renderTable();
    const buyerHeader = within(table()).getByRole("columnheader", { name: "Buyer" });
    expect(buyerHeader).not.toHaveAttribute("aria-sort");

    await user.click(within(buyerHeader).getByRole("button", { name: "Buyer" }));
    expect(buyerHeader).toHaveAttribute("aria-sort", "ascending");
    expect(buyersInTable()).toEqual(["Asha Verma", "Kavya Shah", "Ravi Patel"]);

    await user.click(within(buyerHeader).getByRole("button", { name: "Buyer" }));
    expect(buyerHeader).toHaveAttribute("aria-sort", "descending");
    expect(buyersInTable()).toEqual(["Ravi Patel", "Kavya Shah", "Asha Verma"]);
  });

  it("sorts a number column highest first on the first press", async () => {
    const user = userEvent.setup();
    renderTable();
    const amountHeader = within(table()).getByRole("columnheader", { name: "Amount" });

    await user.click(within(amountHeader).getByRole("button", { name: "Amount" }));

    expect(amountHeader).toHaveAttribute("aria-sort", "descending");
    expect(buyersInTable()).toEqual(["Asha Verma", "Ravi Patel", "Kavya Shah"]);
  });

  it("keeps a sorted column sorted instead of clearing it on a third press", async () => {
    const user = userEvent.setup();
    renderTable();
    const buyerHeader = within(table()).getByRole("columnheader", { name: "Buyer" });
    const sortButton = within(buyerHeader).getByRole("button", { name: "Buyer" });

    await user.click(sortButton);
    await user.click(sortButton);
    await user.click(sortButton);

    expect(buyerHeader).toHaveAttribute("aria-sort", "ascending");
  });

  it("sorts plot numbers naturally, so 2 comes before 12", () => {
    renderTable({ initialSorting: [{ id: "plot", desc: false }] });

    expect(bodyRows().map((row) => within(row).getAllByRole("cell")[0]!.textContent)).toEqual(["2", "12", "45"]);
  });

  it("gives a column that cannot sort no sort button", () => {
    renderTable();

    const refHeader = within(table()).getByRole("columnheader", { name: "Ref" });
    expect(within(refHeader).queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("DataTable, phone cards", () => {
  it("lists each row as a card with the title first and labelled meta lines", () => {
    renderTable({ initialSorting: [{ id: "plot", desc: false }] });

    const cards = within(screen.getByRole("list", { name: "Recent bookings" })).getAllByRole("listitem");
    expect(cards).toHaveLength(3);
    const first = cards[0]!;
    expect(first.firstElementChild).toHaveTextContent("Kavya Shah");
    expect(
      within(first)
        .getAllByRole("term")
        .map((term) => term.textContent),
    ).toEqual(["Plot", "Amount"]);
    expect(
      within(first)
        .getAllByRole("definition")
        .map((value) => value.textContent),
    ).toEqual(["2", "100"]);
  });

  it("leaves hidden columns out of the cards", () => {
    renderTable();

    const list = screen.getByRole("list", { name: "Recent bookings" });
    expect(within(list).queryByText("R-1")).not.toBeInTheDocument();
    expect(within(list).queryByText("Ref")).not.toBeInTheDocument();
  });

  it("sorts the cards from the sort select", async () => {
    const user = userEvent.setup();
    renderTable();

    await user.click(screen.getByRole("combobox", { name: "Sort by" }));
    await user.click(await screen.findByRole("option", { name: "Amount, highest first" }));

    const titles = within(screen.getByRole("list", { name: "Recent bookings" }))
      .getAllByRole("listitem")
      .map((card) => card.firstElementChild?.textContent);
    expect(titles).toEqual(["Asha Verma", "Ravi Patel", "Kavya Shah"]);
  });

  it("offers both directions for every sortable column and none for the others", async () => {
    const user = userEvent.setup();
    renderTable();

    await user.click(screen.getByRole("combobox", { name: "Sort by" }));

    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual([
      "Plot, lowest first",
      "Plot, highest first",
      "Buyer, lowest first",
      "Buyer, highest first",
      "Amount, lowest first",
      "Amount, highest first",
    ]);
  });
});

describe("DataTable states", () => {
  it("shows skeletons instead of rows while loading", () => {
    renderTable({ status: "loading" });

    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("shows the empty state when there are no rows", () => {
    renderTable({ data: [] });

    expect(screen.getByText("No bookings yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows the error state instead of the rows", () => {
    renderTable({ status: "error" });

    expect(screen.getByRole("alert")).toHaveTextContent("Bookings did not load");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
