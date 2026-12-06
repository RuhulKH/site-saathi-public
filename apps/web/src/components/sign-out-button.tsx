"use client";

import { Button } from "@site-saathi/ui/components/button";
import { LogOutIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";

/** Signs out, then returns to the sign in page. */
export function SignOutButton({ label }: { label: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  return (
    <Button
      variant="outline"
      size="lg"
      loading={pending}
      onClick={() => {
        setPending(true);
        authClient.signOut({
          fetchOptions: {
            onSuccess: () => router.push("/login"),
            onError: () => setPending(false),
          },
        });
      }}
    >
      {pending ? null : <LogOutIcon aria-hidden="true" />}
      {label}
    </Button>
  );
}
