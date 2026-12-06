import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authClient } from "@/lib/auth-client";
import { renderWithIntl } from "@/test/intl";

import { UserMenu } from "./user-menu";

const router = vi.hoisted(() => ({ push: vi.fn() }));
const session = vi.hoisted(() => ({
  current: { data: null as null | { user: { name: string; email: string } }, isPending: false },
}));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: () => session.current, signOut: vi.fn() },
}));

function signedInAs(name: string) {
  session.current = { data: { user: { name, email: "asha@example.com" } }, isPending: false };
}

beforeEach(() => {
  vi.clearAllMocks();
  session.current = { data: null, isPending: false };
});

describe("UserMenu", () => {
  it("shows no controls while the session loads", () => {
    session.current = { data: null, isPending: true };
    renderWithIntl(<UserMenu />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("links to sign in when signed out", () => {
    renderWithIntl(<UserMenu />);

    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  });

  // covers: AC-5, and spec 0009 AC-19 (label in name: the name starts with the letters it shows)
  it("names the account button with the initials it shows, then the user", () => {
    signedInAs("Asha Verma");
    renderWithIntl(<UserMenu />);

    expect(screen.getByRole("button", { name: "AV, account menu for Asha Verma" })).toHaveTextContent(/^AV$/);
  });

  // covers: spec 0009 AC-19
  it("starts the name with a Devanagari name's letters, exactly as the avatar shows them", () => {
    signedInAs("राम शर्मा");
    renderWithIntl(<UserMenu />);

    // One grapheme per word: "रा" (with its vowel sign) and "श".
    expect(screen.getByRole("button", { name: "राश, account menu for राम शर्मा" })).toHaveTextContent(/^राश$/);
  });

  it("falls back to a generic name and a person icon without a name", () => {
    signedInAs("");
    renderWithIntl(<UserMenu />);

    const trigger = screen.getByRole("button", { name: "Account menu" });
    expect(trigger.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("shows who is signed in and signs out to the login page", async () => {
    const user = userEvent.setup();
    vi.mocked(authClient.signOut).mockImplementation((async (options?: {
      fetchOptions?: { onSuccess?: () => void };
    }) => {
      options?.fetchOptions?.onSuccess?.();
    }) as unknown as typeof authClient.signOut);
    signedInAs("Asha Verma");
    renderWithIntl(<UserMenu />);

    await user.click(screen.getByRole("button", { name: "AV, account menu for Asha Verma" }));

    expect(await screen.findByText("Signed in as")).toBeInTheDocument();
    expect(screen.getByText("asha@example.com")).toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));

    expect(authClient.signOut).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/login");
  });
});
