import { buttonVariants } from "@site-saathi/ui/components/button";
import { KeyRoundIcon, RefreshCwIcon } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AccessStatus } from "@/components/access/access-views";
import { SignOutButton } from "@/components/sign-out-button";
import { authClient } from "@/lib/auth-client";
import { forwardedCookieHeaders } from "@/lib/forwarded-headers";
import { getAccessMe } from "@/lib/server-api";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("access.noAccess");
  return { title: t("metaTitle") };
}

/** A signed in user with no site yet (AC-19): what to ask for, a way to check again, and sign out. */
export default async function NoAccessPage() {
  const me = await getAccessMe();
  if (!me.ok) redirect("/login");
  if (me.data.isSuperAdmin || me.data.sites.length > 0) redirect("/");

  const session = await authClient.getSession({
    fetchOptions: { headers: await forwardedCookieHeaders(), throw: true },
  });
  const email = session?.user.email;
  const t = await getTranslations("access.noAccess");

  return (
    <AccessStatus icon={KeyRoundIcon} title={t("title")} description={t("description")}>
      {email ? (
        <div className="flex w-full flex-col gap-0.5 rounded-lg bg-muted px-4 py-3 text-left">
          <span className="text-sm text-muted-foreground">{t("accountLabel")}</span>
          <span className="text-base font-semibold break-all text-heading">{email}</span>
        </div>
      ) : null}
      <div className="flex w-full flex-col gap-3 md:w-auto md:flex-row">
        <Link href="/" className={buttonVariants({ size: "lg" })}>
          <RefreshCwIcon aria-hidden="true" />
          {t("checkAgain")}
        </Link>
        <SignOutButton label={t("signOut")} />
      </div>
    </AccessStatus>
  );
}
