import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { landingPath } from "@/lib/landing";
import { getAccessMe } from "@/lib/server-api";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("access.landing");
  return { title: t("metaTitle") };
}

/** The landing page sends each user where they work (AC-19); signed out, to sign in. */
export default async function Landing() {
  const me = await getAccessMe();
  if (!me.ok) redirect("/login");
  redirect(landingPath(me.data));
}
