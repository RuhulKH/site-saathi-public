import { toast } from "@site-saathi/ui/components/sonner";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { fakeApi, renderWithApi } from "@/test/trpc";

import { PrivacyContactCard } from "./privacy-contact-card";

const TENANT = "01a17293-46c8-7292-99f1-495712c09001";

vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

function render(contact: { name: string; mobile: string; email: string } | null) {
  const api = fakeApi({
    "builder.privacyContact": () => contact,
    "builder.setPrivacyContact": () => ({ outcome: "saved" }),
  });
  renderWithApi(<PrivacyContactCard tenantId={TENANT} />, api.link);
  return api;
}

describe("PrivacyContactCard (spec 0017, AC-9)", () => {
  it("says consent waits while no contact is set, checks each field, and saves trimmed values", async () => {
    const user = userEvent.setup();
    const api = render(null);
    expect(await screen.findByText("Not set yet. Consent cannot be recorded until it is.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Enter the contact's name.")).toBeTruthy();
    expect(screen.getByText("Enter a 10 digit mobile starting with 6, 7, 8, or 9.")).toBeTruthy();
    expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }));
    expect(api.inputsOf("builder.setPrivacyContact")).toEqual([]);

    await user.type(screen.getByRole("textbox", { name: "Name" }), "  Priya Shah ");
    await user.type(screen.getByRole("textbox", { name: "Mobile" }), "9812345678");
    await user.type(screen.getByRole("textbox", { name: "Email" }), " privacy@builder.example ");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Privacy contact saved"));
    expect(api.inputsOf("builder.setPrivacyContact")).toEqual([
      { tenantId: TENANT, name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" },
    ]);
  });

  it("fills the form with the saved contact", async () => {
    render({ name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" });
    expect(((await screen.findByRole("textbox", { name: "Name" })) as HTMLInputElement).value).toBe("Priya Shah");
    expect(screen.queryByText(/Not set yet/)).toBeNull();
  });
});
