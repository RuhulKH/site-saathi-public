import { Wordmark } from "@site-saathi/ui/components/wordmark";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { safeReturnPath } from "@/lib/return-path";

import { AuthForms } from "./auth-forms";
import { BrandPanel } from "./brand-panel";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth");
  return { title: t("metaTitle") };
}

/** Sign in or sign up, returning to a checked `next` path when one is given (spec 0018, AC-7). */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const next = safeReturnPath((await searchParams).next);
  return (
    <div className="grid min-h-svh md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <BrandPanel />
      <main id="main" className="flex flex-col justify-center px-4 py-10 md:px-10">
        <div className="mx-auto flex w-full max-w-md flex-col gap-8">
          <Wordmark className="md:hidden" />
          <AuthForms next={next} />
        </div>
      </main>
    </div>
  );
}
