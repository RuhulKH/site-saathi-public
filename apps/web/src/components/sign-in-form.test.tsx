import { toast } from "@site-saathi/ui/components/sonner";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { authClient } from "@/lib/auth-client";
import { renderWithIntl } from "@/test/intl";

import { SignInForm } from "./sign-in-form";

const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

// The auth server is the boundary: each test decides how it answers.
vi.mock("@/lib/auth-client", () => ({ authClient: { signIn: { email: vi.fn() } } }));

type Callbacks = {
  onSuccess: () => void;
  onError: (context: { error: { code?: string; status?: number; message?: string } }) => void;
};
const signIn = authClient.signIn.email as unknown as Mock<
  (body: { email: string; password: string }, callbacks: Callbacks) => Promise<void>
>;

const emailBox = () => screen.getByRole("textbox", { name: "Email" });
const passwordBox = () => screen.getByLabelText(/^Password/);
const submit = () => screen.getByRole("button", { name: "Sign in" });

async function fillAndSubmit(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(emailBox(), email);
  await user.type(passwordBox(), password);
  await user.click(submit());
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(toast, "error").mockImplementation(() => "toast-id");
  vi.spyOn(toast, "success").mockImplementation(() => "toast-id");
});

describe("SignInForm", () => {
  // covers: AC-5
  it("takes its heading and labels from auth.json", () => {
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeInTheDocument();
    expect(emailBox()).toHaveAttribute("autocomplete", "email");
    expect(passwordBox()).toHaveAttribute("type", "password");
    expect(passwordBox()).toHaveAttribute("autocomplete", "current-password");
  });

  // covers: AC-5
  it("shows a worded error on each empty field and does not call the server", async () => {
    const user = userEvent.setup();
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await user.click(submit());

    expect(await screen.findByText("Enter a valid email address.")).toBeInTheDocument();
    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("links each error to its field for screen readers", async () => {
    const user = userEvent.setup();
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await user.click(submit());

    expect(emailBox()).toHaveAttribute("aria-invalid", "true");
    expect(emailBox()).toHaveAccessibleDescription("Enter a valid email address.");
    expect(passwordBox()).toHaveAccessibleDescription("Password must be at least 8 characters.");
  });

  it("rejects a password shorter than 8 characters", async () => {
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await fillAndSubmit("asha@example.com", "short");

    expect(await screen.findByText("Password must be at least 8 characters.")).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("signs in with the typed email and password, then opens the dashboard", async () => {
    signIn.mockImplementation(async (_body, { onSuccess }) => onSuccess());
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await fillAndSubmit("asha@example.com", "correct horse");

    expect(signIn).toHaveBeenCalledWith({ email: "asha@example.com", password: "correct horse" }, expect.anything());
    expect(router.push).toHaveBeenCalledWith("/");
    expect(toast.success).toHaveBeenCalledWith("Signed in");
  });

  // Spec 0018, AC-7: back to the launch register form the visitor came from.
  it("returns to the checked next path after signing in", async () => {
    signIn.mockImplementation(async (_body, { onSuccess }) => onSuccess());
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} next="/launch/aladdin-park/register" />);

    await fillAndSubmit("asha@example.com", "correct horse");

    expect(router.push).toHaveBeenCalledWith("/launch/aladdin-park/register");
  });

  // covers: AC-5
  it("explains a wrong email or password in words from auth.json and stays on the form", async () => {
    signIn.mockImplementation(async (_body, { onError }) =>
      onError({ error: { code: "INVALID_EMAIL_OR_PASSWORD", status: 401 } }),
    );
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await fillAndSubmit("asha@example.com", "wrong password");

    expect(toast.error).toHaveBeenCalledWith("That email and password do not match. Check them and try again.");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("asks the user to wait when the server rate limits sign in", async () => {
    signIn.mockImplementation(async (_body, { onError }) => onError({ error: { status: 429 } }));
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await fillAndSubmit("asha@example.com", "wrong password");

    expect(toast.error).toHaveBeenCalledWith("Too many attempts. Wait a minute, then try again.");
  });

  it("never shows the server's raw error text", async () => {
    signIn.mockImplementation(async (_body, { onError }) =>
      onError({ error: { code: "INTERNAL", status: 500, message: "connect ECONNREFUSED 10.0.0.5:5432" } }),
    );
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await fillAndSubmit("asha@example.com", "correct horse");

    expect(toast.error).toHaveBeenCalledWith("Something went wrong. Please try again.");
    expect(screen.queryByText(/ECONNREFUSED/)).not.toBeInTheDocument();
  });

  it("shows a busy button while signing in", async () => {
    signIn.mockImplementation(() => new Promise(() => {}));
    renderWithIntl(<SignInForm onSwitchToSignUp={() => {}} />);

    await fillAndSubmit("asha@example.com", "correct horse");

    expect(await screen.findByRole("button", { name: "Signing in…" })).toHaveAttribute("aria-busy", "true");
  });

  it("switches to sign up from the Create an account button", async () => {
    const user = userEvent.setup();
    const onSwitchToSignUp = vi.fn();
    renderWithIntl(<SignInForm onSwitchToSignUp={onSwitchToSignUp} />);

    await user.click(screen.getByRole("button", { name: "Create an account" }));

    expect(onSwitchToSignUp).toHaveBeenCalledTimes(1);
  });
});
