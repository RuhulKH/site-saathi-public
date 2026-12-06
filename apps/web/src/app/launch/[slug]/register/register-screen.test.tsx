import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { RegisterScreen } from "./register-screen";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// Spec 0018, AC-7, AC-8: the online register form.

const LAUNCH = {
  id: "launch-1",
  startsAt: new Date("2027-01-23T05:30:00.000Z"),
  onlineClosesAt: new Date("2027-01-22T14:30:00.000Z"),
  cashDeadlineAt: new Date("2027-01-23T12:30:00.000Z"),
  selectionOpensAt: new Date("2027-01-23T05:40:00.000Z"),
  feePerSelectionPaise: 10_000n,
  maxSelections: 5,
  venue: null,
  officeMobile: "9876500000",
};

function form(overrides: Record<string, unknown> = {}) {
  return {
    siteId: IDS.site,
    siteName: "Aladdin Park",
    state: "open",
    launch: LAUNCH,
    prefill: { name: "Neha Joshi", mobile: "", locked: false },
    teamMember: false,
    registration: null,
    ...overrides,
  };
}

function renderForm(handlers: Record<string, Handler>) {
  const api = fakeApi({ "launches.registerForm": () => form(), ...handlers });
  renderWithApi(<RegisterScreen slug="aladdin-park" />, api.link);
  return api;
}

beforeEach(() => router.push.mockClear());

describe("RegisterScreen (spec 0018)", () => {
  it("registers with the typed name and mobile, then opens the registration (AC-7)", async () => {
    const api = renderForm({
      "launches.register": () => ({
        outcome: "registered",
        siteId: IDS.site,
        registrationId: "registration-1",
        number: "AP/REG/0001",
      }),
    });
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Register for the Aladdin Park launch" })).toBeTruthy();
    expect(screen.getByText("₹100 per plot you want to select, up to 5")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: /^Your name/ }) as HTMLInputElement).value).toBe("Neha Joshi");
    await user.type(screen.getByRole("textbox", { name: /^Your mobile/ }), "9123400011");
    await user.click(screen.getByRole("button", { name: "Register" }));
    await waitFor(() =>
      expect(api.inputsOf("launches.register")).toEqual([
        { slug: "aladdin-park", name: "Neha Joshi", mobile: "9123400011" },
      ]),
    );
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/sites/${IDS.site}/registration`));
  });

  it("shows a linked account's saved name and mobile read only", async () => {
    renderForm({
      "launches.registerForm": () => form({ prefill: { name: "Asha Patel", mobile: "9876543210", locked: true } }),
    });
    const name = (await screen.findByRole("textbox", { name: /^Your name/ })) as HTMLInputElement;
    expect(name.readOnly).toBe(true);
    expect(screen.getByText("These are the name and mobile the builder already has for you.")).toBeTruthy();
  });

  it("checks the mobile before any call, and words a mobile the builder already has (AC-8)", async () => {
    const api = renderForm({ "launches.register": () => ({ outcome: "mobile_in_use" }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Register" }));
    expect(await screen.findByText("Enter a 10 digit mobile number starting with 6, 7, 8, or 9.")).toBeTruthy();
    expect(api.inputsOf("launches.register")).toEqual([]);
    await user.type(screen.getByRole("textbox", { name: /^Your mobile/ }), "9876543210");
    await user.click(screen.getByRole("button", { name: "Register" }));
    expect(
      await screen.findByText("This mobile is already registered with this builder. Please visit the site office."),
    ).toBeTruthy();
  });

  it("shows a team account's notice, or the closed window's, in place of the form", async () => {
    renderForm({ "launches.registerForm": () => form({ teamMember: true }) });
    expect(await screen.findByText(/You are signed in with a team account/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Register" })).toBeNull();
  });

  it("says when online registration has closed, with the office to call", async () => {
    renderForm({ "launches.registerForm": () => form({ state: "online_closed" }) });
    expect(await screen.findByText("Online registration has closed. Please visit the site office")).toBeTruthy();
    expect(screen.getByText(/98765 00000/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Register" })).toBeNull();
  });
});
