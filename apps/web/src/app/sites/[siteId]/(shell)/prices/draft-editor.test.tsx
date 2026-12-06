import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { FakeEventSource, fakeApi, renderWithApi } from "@/test/trpc";

import { DraftEditor } from "./draft-editor";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const DRAFT_ID = "01a17293-46c8-7292-99f1-495712c09801";

/** A draft of version 2 copied from version 1: Corner adds ₹100, then Legal per plot and Development per sq.ft. */
const DRAFT = {
  id: DRAFT_ID,
  version: 2,
  status: "draft",
  basedOnId: "01a17293-46c8-7292-99f1-495712c09800",
  basedOnVersion: 1,
  note: null,
  baseRatePaisePerSqft: 1_200_00n,
  premiums: [{ id: "01a17293-46c8-7292-99f1-495712c09901", when: "corner", ratePaisePerSqft: 100_00n }],
  charges: [
    { id: "01a17293-46c8-7292-99f1-495712c09a01", code: "legal", basis: "flat", amountPaise: 15_000_00n },
    { id: "01a17293-46c8-7292-99f1-495712c09a02", code: "development", basis: "per_sqft", amountPaise: 150_00n },
  ],
  effectiveFrom: null,
  publishedAt: null,
  publishedBy: null,
  publishedByName: null,
  withdrawnAt: null,
  withdrawnBy: null,
  withdrawnByName: null,
  discardedAt: null,
  updatedAt: new Date("2026-11-24T05:30:00Z"),
};

function renderEditor() {
  const api = fakeApi({
    "prices.version": () => DRAFT,
    "prices.current": () => ({ list: null }),
    "plots.list": () => ({
      plots: [
        {
          id: IDS.plot,
          number: "1",
          sortOrder: 1,
          widthFt: 30,
          depthFt: 40,
          areaSqft: 1200,
          facing: "e",
          isCorner: true,
          roadWidthM: null,
          gardenFacing: false,
          mainRoad: false,
          tags: ["Transformer side"],
        },
      ],
    }),
    "plots.statusSnapshot": () => ({
      plots: [{ id: IDS.plot, status: "available", statusVersion: 0 }],
      at: new Date(),
    }),
  });
  renderWithApi(<DraftEditor siteId={IDS.site} draftId={DRAFT_ID} />, api.link);
  return api;
}

const row = (name: string) => screen.getByRole("group", { name });

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DraftEditor rows by keyboard (spec 0010, AC-19)", () => {
  it("adds a premium from the keyboard and moves focus to its Condition", async () => {
    const user = userEvent.setup();
    renderEditor();
    const add = await screen.findByRole("button", { name: "Add premium" });

    add.focus();
    await user.keyboard("{Enter}");

    const added = await screen.findByRole("group", { name: "Premium 2" });
    expect(within(added).getByRole("combobox", { name: "Condition" })).toHaveFocus();
  });

  it("removes a premium from the keyboard, focusing the next row, else the one before, else Add premium", async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Add premium" }));
    await screen.findByRole("group", { name: "Premium 2" });

    within(row("Premium 1")).getByRole("button", { name: "Remove premium 1" }).focus();
    await user.keyboard("{Enter}");
    // The second row moved up to become premium 1, and has the focus.
    expect(within(row("Premium 1")).getByRole("combobox", { name: "Condition" })).toHaveFocus();
    expect(screen.queryByRole("group", { name: "Premium 2" })).not.toBeInTheDocument();

    within(row("Premium 1")).getByRole("button", { name: "Remove premium 1" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Add premium" })).toHaveFocus();
    expect(screen.getByText("No premiums. Every plot is priced at the base rate.")).toBeInTheDocument();
  });

  it("adds and removes charges the same way, the last one handing focus to the row before it", async () => {
    const user = userEvent.setup();
    renderEditor();

    const add = await screen.findByRole("button", { name: "Add charge" });
    add.focus();
    await user.keyboard("{Enter}");
    const added = await screen.findByRole("group", { name: "Charge 3" });
    expect(within(added).getByRole("combobox", { name: "Charge" })).toHaveFocus();

    within(added).getByRole("button", { name: "Remove charge 3" }).focus();
    await user.keyboard("{Enter}");
    expect(within(row("Charge 2")).getByRole("combobox", { name: "Charge" })).toHaveFocus();
  });

  it("gives every field a visible label", async () => {
    renderEditor();
    await screen.findByRole("group", { name: "Premium 1" });

    const fields = [...screen.getAllByRole("textbox"), ...screen.getAllByRole("combobox")];
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      const id = field.getAttribute("id");
      const labelledBy = field.getAttribute("aria-labelledby");
      const label =
        (labelledBy && document.getElementById(labelledBy.split(" ")[0]!)) ||
        (id && document.querySelector(`label[for="${CSS.escape(id)}"]`));
      // A label element on the page, not a placeholder or an aria-label nobody sees.
      expect(label, `${field.outerHTML.slice(0, 80)} has no visible label`).toBeTruthy();
      expect((label as HTMLElement).textContent?.trim()).not.toBe("");
    }
  });
});
