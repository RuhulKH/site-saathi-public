import { toast } from "@site-saathi/ui/components/sonner";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { authClient } from "@/lib/auth-client";
import { renderWithIntl } from "@/test/intl";

import { SignUpForm } from "./sign-up-form";

const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/lib/auth-client", () => ({ authClient: { signUp: { email: vi.fn() } } }));

type Callbacks = { onSuccess: () => void; onError: (context: { error: { code?: string; status?: number } }) => void };
const signUp = authClient.signUp.email as unknown as Mock<
  (body: { email: string; password: string; name: string }, callbacks: Callbacks) => Promise<void>
>;

async function fillAndSubmit(name: string, email: string, password: string) {
  const user = userEvent.setup();
  if (name) {
    await user.type(screen.getByRole("textbox", { name: "Full name" }), name);
  }
  await user.type(screen.getByRole("textbox", { name: "Email" }), email);
  await user.type(screen.getByLabelText(/^Password/), password);
  await user.click(screen.getByRole("button", { name: "Create account" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(toast, "error").mockImplementation(() => "toast-id");
  vi.spyOn(toast, "success").mockImplementation(() => "toast-id");
});

describe("SignUpForm", () => {
  // covers: AC-5
  it("takes its heading from auth.json", () => {
    renderWithIntl(<SignUpForm onSwitchToSignIn={() => {}} />);

    expect(screen.getByRole("heading", { level: 1, name: "Create your account" })).toBeInTheDocument();
  });

  // covers: AC-5
  it("asks for a full name of at least two characters", async () => {
    renderWithIntl(<SignUpForm onSwitchToSignIn={() => {}} />);

    await fillAndSubmit(" A ", "asha@example.com", "correct horse");

    expect(await screen.findByText("Enter your full name (at least 2 characters).")).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });

  it("creates the account, then opens the dashboard", async () => {
    signUp.mockImplementation(async (_body, { onSuccess }) => onSuccess());
    renderWithIntl(<SignUpForm onSwitchToSignIn={() => {}} />);

    await fillAndSubmit("Asha Verma", "asha@example.com", "correct horse");

    expect(signUp).toHaveBeenCalledWith(
      { name: "Asha Verma", email: "asha@example.com", password: "correct horse" },
      expect.anything(),
    );
    expect(router.push).toHaveBeenCalledWith("/");
    expect(toast.success).toHaveBeenCalledWith("Account created");
  });

  it("points an existing user to sign in", async () => {
    signUp.mockImplementation(async (_body, { onError }) =>
      onError({ error: { code: "USER_ALREADY_EXISTS", status: 422 } }),
    );
    renderWithIntl(<SignUpForm onSwitchToSignIn={() => {}} />);

    await fillAndSubmit("Asha Verma", "asha@example.com", "correct horse");

    expect(toast.error).toHaveBeenCalledWith("An account with this email already exists. Sign in instead.");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("switches back to sign in", async () => {
    const user = userEvent.setup();
    const onSwitchToSignIn = vi.fn();
    renderWithIntl(<SignUpForm onSwitchToSignIn={onSwitchToSignIn} />);

    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(onSwitchToSignIn).toHaveBeenCalledTimes(1);
  });
});
