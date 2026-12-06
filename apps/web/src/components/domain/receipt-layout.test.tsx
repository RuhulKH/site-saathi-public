import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithIntl } from "@/test/intl";

import { ReceiptLayout, type ReceiptLayoutProps } from "./receipt-layout";

type ReceiptSchedule = NonNullable<ReceiptLayoutProps["schedule"]>;

const RECEIPT: ReceiptLayoutProps = {
  copy: "original",
  receiptNumber: "SE-2026-0042",
  bookingNumber: "SE-B-0012",
  issuedAt: "2026-10-24T10:15:00.000Z",
  amountPaise: 12500050n,
  buyer: { name: "Asha Verma", phone: "9876543210" },
  plot: { number: "45", status: "booked", areaSqFt: 1200, description: "East facing corner plot" },
  receivedBy: "Ravi Patel",
  site: {
    name: "Sai Enclave",
    address: { line: "Survey 12", locality: "Sanand", taluka: null, district: "Ahmedabad", state: "GJ", pin: "382110" },
    rera: "PR/GJ/AHMEDABAD/2026/1234",
  },
};

const NO_ADDRESS = { line: null, locality: null, taluka: null, district: null, state: null, pin: null };

/** The value printed beside a receipt label. */
function valueOf(label: string) {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling;
}

describe("ReceiptLayout", () => {
  // covers: AC-5, AC-9
  it("prints every field from its props beside its label from receipt.json", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} />);

    expect(screen.getByRole("heading", { name: "Payment receipt" })).toBeInTheDocument();
    expect(valueOf("Receipt no.")).toHaveTextContent("SE-2026-0042");
    expect(valueOf("Booking no.")).toHaveTextContent("SE-B-0012");
    expect(valueOf("Issued on")).toHaveTextContent("24 Oct 2026, 3:45 PM");
    expect(valueOf("Buyer")).toHaveTextContent("Asha Verma");
    expect(valueOf("Mobile")).toHaveTextContent("98765 43210");
    expect(valueOf("Plot")).toHaveTextContent("Plot 45");
    expect(valueOf("Plot")).toHaveTextContent("East facing corner plot");
    expect(valueOf("Area")).toHaveTextContent("1,200 sq ft");
    expect(valueOf("Payment mode")).toHaveTextContent("Cash");
    expect(screen.getByText("Ravi Patel")).toBeInTheDocument();
    expect(screen.getByText("Sai Enclave")).toBeInTheDocument();
    expect(screen.getByText("Survey 12, Sanand, Ahmedabad, Gujarat 382110")).toBeInTheDocument();
  });

  // covers: AC-9
  it("shows the amount received with the rupee sign, Indian grouping, and two decimals", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} amountPaise={12500000n} />);

    expect(screen.getByText("Amount received").nextElementSibling).toHaveTextContent("₹1,25,000.00");
  });

  // covers: spec 0010 AC-16
  it("prints List price, Discount, and Total above the payment lines, with two decimals", () => {
    renderWithIntl(
      <ReceiptLayout
        {...RECEIPT}
        price={{ listPricePaise: 18_00_000_00n, discountPaise: 50_000_00n, totalPaise: 17_50_000_00n }}
      />,
    );

    expect(valueOf("List price")).toHaveTextContent("₹18,00,000.00");
    expect(valueOf("Discount")).toHaveTextContent("-₹50,000.00");
    expect(valueOf("Total price")).toHaveTextContent("₹17,50,000.00");
    const labels = screen.getAllByRole("term").map((term) => term.textContent);
    expect(labels.slice(labels.indexOf("Area"))).toEqual([
      "Area",
      "List price",
      "Discount",
      "Total price",
      "Payment mode",
    ]);
  });

  // covers: spec 0010 AC-16
  it("leaves Discount out when there is none, and prints only the total of a booking made before price lists", () => {
    const { unmount } = renderWithIntl(
      <ReceiptLayout
        {...RECEIPT}
        price={{ listPricePaise: 18_00_000_00n, discountPaise: 0n, totalPaise: 18_00_000_00n }}
      />,
    );
    expect(valueOf("List price")).toHaveTextContent("₹18,00,000.00");
    expect(screen.queryByText("Discount", { selector: "dt" })).not.toBeInTheDocument();
    expect(valueOf("Total price")).toHaveTextContent("₹18,00,000.00");
    unmount();

    renderWithIntl(
      <ReceiptLayout {...RECEIPT} price={{ listPricePaise: null, discountPaise: 0n, totalPaise: 13_00_000_00n }} />,
    );
    expect(screen.queryByText("List price", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.queryByText("Discount", { selector: "dt" })).not.toBeInTheDocument();
    expect(valueOf("Total price")).toHaveTextContent("₹13,00,000.00");
  });

  // covers: AC-2
  it("shows the plot status as a badge with its word", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} />);

    expect(within(valueOf("Plot") as HTMLElement).getByText("Booked")).toBeInTheDocument();
  });

  it("prints the RERA line only when the site has one", () => {
    const { unmount } = renderWithIntl(<ReceiptLayout {...RECEIPT} />);
    expect(screen.getByText("RERA registration: PR/GJ/AHMEDABAD/2026/1234")).toBeInTheDocument();
    unmount();

    renderWithIntl(<ReceiptLayout {...RECEIPT} site={{ name: "Sai Enclave", address: NO_ADDRESS }} />);
    expect(screen.queryByText(/RERA registration/)).not.toBeInTheDocument();
  });

  // Spec 0012, AC-4: the filled address parts on one line, the state by its name.
  it("prints the site's address as one line from its filled parts", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} />);
    expect(screen.getByText("Survey 12, Sanand, Ahmedabad, Gujarat 382110")).toBeInTheDocument();
  });

  it("leaves out the area row and the status badge when they are unknown", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} plot={{ number: "45" }} />);

    expect(screen.queryByText("Area", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.queryByText("Booked")).not.toBeInTheDocument();
  });

  // Spec 0005, AC-11.
  it("labels every print but the first as a duplicate copy", () => {
    const { unmount } = renderWithIntl(<ReceiptLayout {...RECEIPT} />);
    expect(screen.queryByText("Duplicate copy")).not.toBeInTheDocument();
    unmount();

    renderWithIntl(<ReceiptLayout {...RECEIPT} copy="duplicate" />);
    expect(within(screen.getByRole("article")).getByText("Duplicate copy")).toBeInTheDocument();
  });

  // Spec 0005, AC-11: plot size, and a site with no address or RERA yet (#15).
  it("prints the plot size, and leaves out an address the site does not have", () => {
    renderWithIntl(
      <ReceiptLayout
        {...RECEIPT}
        plot={{ number: "45", size: { widthFt: 12, depthFt: 40 } }}
        site={{ name: "Aladdin Park", address: NO_ADDRESS, rera: null }}
      />,
    );

    expect(valueOf("Size")).toHaveTextContent("12 × 40 ft");
    expect(screen.queryByText(/RERA registration/)).not.toBeInTheDocument();
    expect(screen.getByText("Aladdin Park").parentElement?.children).toHaveLength(1);
  });

  it("says the receiver is not recorded when the account is gone", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} receivedBy={null} />);
    expect(screen.getByText("Not recorded")).toBeInTheDocument();
  });

  // covers: AC-9
  it("carries no app chrome: no buttons, links, or navigation", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} />);

    const receipt = screen.getByRole("article");
    expect(within(receipt).queryAllByRole("button")).toEqual([]);
    expect(within(receipt).queryAllByRole("link")).toEqual([]);
    expect(within(receipt).queryAllByRole("navigation")).toEqual([]);
  });
});

describe("ReceiptLayout's schedule block (spec 0011, AC-13)", () => {
  const rupees = (value: number) => BigInt(value) * 100n;
  const row = (n: number) => `01a17293-46c8-7292-99f1-495712c098${String(n).padStart(2, "0")}`;
  /** ₹4,30,250 toward plot 45: the rest of the down payment, then part of installment 1. */
  const SCHEDULE: ReceiptSchedule = {
    v: 1,
    settled: [
      { installmentId: row(1), kind: "down_payment", appliedPaise: rupees(3_99_000), nowPaid: true },
      { installmentId: row(2), kind: "monthly", number: 1, count: 24, appliedPaise: rupees(31_250), nowPaid: false },
    ],
    paidToDatePaise: rupees(4_81_250),
    payablePaise: rupees(18_00_000),
    balancePaise: rupees(13_18_750),
    nextDue: { kind: "monthly", number: 1, count: 24, dueDate: "2027-02-05", leftPaise: rupees(25_000) },
  };

  const block = () => screen.getByRole("region", { name: "Payment schedule" });
  const valueIn = (label: string) => within(block()).getByText(label, { selector: "dt" }).nextElementSibling;

  it("labels an installment, and prints each row it went to, the totals, and the next due", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} purpose="installment" schedule={SCHEDULE} />);

    expect(screen.getByText("Installment received")).toBeInTheDocument();
    const [first, second] = within(block()).getAllByRole("listitem");
    expect(first).toHaveTextContent("Down payment · Paid in full₹3,99,000.00");
    expect(second).toHaveTextContent("Installment 1 of 24 · Part paid₹31,250.00");
    expect(valueIn("Paid to date")).toHaveTextContent("₹4,81,250.00");
    expect(valueIn("Payable")).toHaveTextContent("₹18,00,000.00");
    expect(valueIn("Balance left")).toHaveTextContent("₹13,18,750.00");
    expect(valueIn("Next due")).toHaveTextContent("₹25,000.00 on 5 Feb 2027Installment 1 of 24");
  });

  const monthly = (length: number) =>
    Array.from({ length }, (_, index) => ({
      installmentId: row(index + 1),
      kind: "monthly" as const,
      number: index + 1,
      count: 24,
      appliedPaise: rupees(31_250),
      nowPaid: index < length - 1,
    }));
  // jsdom applies no CSS, so what shows on screen and on paper is read from the print classes.
  const onScreen = () =>
    within(block())
      .getAllByRole("listitem")
      .filter((item) => !item.classList.contains("hidden"));
  const onPaper = () =>
    within(block())
      .getAllByRole("listitem")
      .filter((item) => !item.classList.contains("print:hidden"));

  it("folds rows past the fourth into one line on screen", () => {
    renderWithIntl(
      <ReceiptLayout {...RECEIPT} purpose="installment" schedule={{ ...SCHEDULE, settled: monthly(6) }} />,
    );

    const items = onScreen();
    expect(items).toHaveLength(5);
    expect(items[3]).toHaveTextContent("Installment 4 of 24 · Paid in full");
    expect(items[4]).toHaveTextContent("2 more rows · Part paid₹62,500.00");
  });

  it("lists two rows on paper and folds the rest, so the longest receipt stays one A5 page", () => {
    renderWithIntl(
      <ReceiptLayout {...RECEIPT} purpose="installment" schedule={{ ...SCHEDULE, settled: monthly(6) }} />,
    );

    const items = onPaper();
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveTextContent("Installment 2 of 24 · Paid in full₹31,250.00");
    expect(items[2]).toHaveTextContent("4 more rows · Part paid₹1,25,000.00");
  });

  it("never folds a single row on paper: three rows print in full", () => {
    renderWithIntl(
      <ReceiptLayout {...RECEIPT} purpose="installment" schedule={{ ...SCHEDULE, settled: monthly(3) }} />,
    );

    expect(onPaper().map((item) => item.textContent)).toEqual([
      "Installment 1 of 24 · Paid in full₹31,250.00",
      "Installment 2 of 24 · Paid in full₹31,250.00",
      "Installment 3 of 24 · Part paid₹31,250.00",
    ]);
    expect(onScreen()).toHaveLength(3);
  });

  it("lists two rows in full on screen and on paper, with no fold line", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} purpose="installment" schedule={SCHEDULE} />);

    expect(onScreen()).toHaveLength(2);
    expect(onPaper()).toHaveLength(2);
    expect(within(block()).queryByText(/more rows/)).not.toBeInTheDocument();
  });

  it("lists four rows in full on screen, but two and a fold of the other two on paper", () => {
    renderWithIntl(
      <ReceiptLayout {...RECEIPT} purpose="installment" schedule={{ ...SCHEDULE, settled: monthly(4) }} />,
    );

    expect(onScreen().map((item) => item.textContent)).toEqual([
      "Installment 1 of 24 · Paid in full₹31,250.00",
      "Installment 2 of 24 · Paid in full₹31,250.00",
      "Installment 3 of 24 · Paid in full₹31,250.00",
      "Installment 4 of 24 · Part paid₹31,250.00",
    ]);
    expect(onPaper().map((item) => item.textContent)).toEqual([
      "Installment 1 of 24 · Paid in full₹31,250.00",
      "Installment 2 of 24 · Paid in full₹31,250.00",
      "2 more rows · Part paid₹62,500.00",
    ]);
  });

  it("says Paid in full on a fold only when every row it stands for is paid, each fold on its own medium", () => {
    const allPaid = monthly(6).map((settled) => ({ ...settled, nowPaid: true }));
    renderWithIntl(<ReceiptLayout {...RECEIPT} purpose="installment" schedule={{ ...SCHEDULE, settled: allPaid }} />);

    const screenFold = onScreen().at(-1);
    const paperFold = onPaper().at(-1);
    expect(screenFold).toHaveTextContent("2 more rows · Paid in full₹62,500.00");
    expect(paperFold).toHaveTextContent("4 more rows · Paid in full₹1,25,000.00");
    expect(onPaper()).not.toContain(screenFold);
    expect(onScreen()).not.toContain(paperFold);
  });

  it("says Fully paid when nothing is left, and Awaiting the stage for a row with no date yet", () => {
    const { unmount } = renderWithIntl(
      <ReceiptLayout {...RECEIPT} schedule={{ ...SCHEDULE, balancePaise: 0n, nextDue: null }} />,
    );
    expect(valueIn("Next due")).toHaveTextContent(/^Fully paid$/);
    unmount();

    renderWithIntl(
      <ReceiptLayout
        {...RECEIPT}
        schedule={{
          ...SCHEDULE,
          nextDue: {
            kind: "plan_row",
            label: "Registry",
            dueDate: null,
            stageName: "Registry",
            leftPaise: rupees(5_40_000),
          },
        }}
      />,
    );
    expect(valueIn("Next due")).toHaveTextContent("₹5,40,000.00, awaiting RegistryRegistry");
  });

  it("prints a receipt from before payment plans as before, with no schedule block", () => {
    renderWithIntl(<ReceiptLayout {...RECEIPT} />);

    expect(screen.getByText("Amount received")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Payment schedule" })).not.toBeInTheDocument();
  });
});

// Spec 0016, AC-4, AC-10: a token's receipt, and a booking receipt that applied one.
describe("ReceiptLayout for tokens (spec 0016)", () => {
  it("prints a token with no booking number or price, the word Token, and how long it held the plot", () => {
    renderWithIntl(
      <ReceiptLayout
        {...RECEIPT}
        bookingNumber={null}
        amountPaise={11_000_00n}
        plot={{ number: "45", status: "held" }}
        purpose="token"
        token={{ holdUntil: "2026-12-01T06:30:00.000Z" }}
      />,
    );

    expect(screen.queryByText("Booking no.")).not.toBeInTheDocument();
    expect(screen.queryByText("Total price")).not.toBeInTheDocument();
    expect(screen.getByText("Token")).toBeInTheDocument();
    expect(valueOf("Plot held until")).toHaveTextContent("1 Dec 2026, 12:00 PM");
  });

  it("lists each token a booking applied above this payment's rows, counted in paid to date", () => {
    const schedule: ReceiptSchedule = {
      v: 1,
      tokens: [{ receiptNumber: "SE/2026-27/00007", amountPaise: 11_000_00n }],
      settled: [],
      paidToDatePaise: 1_36_000_50n,
      payablePaise: 18_00_000_00n,
      balancePaise: 16_63_999_50n,
      nextDue: null,
    };
    renderWithIntl(<ReceiptLayout {...RECEIPT} schedule={schedule} />);

    const block = screen.getByRole("region", { name: "Payment schedule" });
    expect(within(block).getByText("Token SE/2026-27/00007 applied")).toBeInTheDocument();
    expect(within(block).getByText("₹11,000.00")).toBeInTheDocument();
  });
});

// Spec 0016, AC-9: a refund's receipt.
describe("ReceiptLayout for a refund (spec 0016)", () => {
  it("prints a refund receipt with the token it pays back and who paid it", () => {
    renderWithIntl(
      <ReceiptLayout
        {...RECEIPT}
        bookingNumber={null}
        amountPaise={11_000_00n}
        plot={{ number: "45" }}
        purpose="refund"
        refund={{ tokenReceiptNumber: "SE/2026-27/00007" }}
      />,
    );

    expect(screen.getByRole("heading", { name: "Refund receipt" })).toBeInTheDocument();
    expect(valueOf("Refund of token")).toHaveTextContent("SE/2026-27/00007");
    expect(screen.getByText("Refund paid")).toBeInTheDocument();
    expect(screen.getByText("Paid by")).toBeInTheDocument();
    expect(screen.queryByText("Received by")).not.toBeInTheDocument();
  });
});
