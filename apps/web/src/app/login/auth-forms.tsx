"use client";

import { useState } from "react";

import { SignInForm } from "@/components/sign-in-form";
import { SignUpForm } from "@/components/sign-up-form";

/** Sign in, or sign up; both return to `next` when the page passed a checked one (spec 0018, AC-7). */
export function AuthForms({ next = null }: { next?: string | null }) {
  const [showSignIn, setShowSignIn] = useState(true);

  return showSignIn ? (
    <SignInForm next={next} onSwitchToSignUp={() => setShowSignIn(false)} />
  ) : (
    <SignUpForm next={next} onSwitchToSignIn={() => setShowSignIn(true)} />
  );
}
