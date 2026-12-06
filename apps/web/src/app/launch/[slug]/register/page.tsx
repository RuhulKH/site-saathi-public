import { SITE_SLUG_PATTERN } from "@site-saathi/api/modules/sites/rules";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";

import { getAccessMe, serverQueries } from "@/lib/server-api";

import { RegisterScreen } from "./register-screen";

type Params = Promise<{ slug: string }>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("launch.registerForm");
  return { title: t("metaTitle"), robots: { index: false, follow: false } };
}

/**
 * The online register form (spec 0018, AC-7): signed out, it sends the visitor to sign in or sign up and back here
 * (`next`); signed in, it shows the launch, the name and mobile to register with, or why they cannot. It reads the
 * session, so it is never cached.
 */
export default async function RegisterPage({ params }: { params: Params }) {
  const { slug } = await params;
  if (!SITE_SLUG_PATTERN.test(slug)) notFound();
  const me = await getAccessMe();
  if (!me.ok) {
    if (me.code === "UNAUTHORIZED") redirect(`/login?next=${encodeURIComponent(`/launch/${slug}/register`)}`);
    notFound();
  }
  const { queryClient, trpc } = await serverQueries();
  await queryClient.prefetchQuery(trpc.launches.registerForm.queryOptions({ slug }));

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto w-full max-w-5xl px-4 py-3">
          <Wordmark className="text-lg" />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-4 py-8 md:py-12">
        <HydrationBoundary state={dehydrate(queryClient)}>
          <RegisterScreen slug={slug} />
        </HydrationBoundary>
      </main>
    </div>
  );
}
