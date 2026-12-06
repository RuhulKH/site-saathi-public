"use client";

import { Button } from "@site-saathi/ui/components/button";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * A first render of a launch page that failed (spec 0018, AC-5): the API or Valkey was down and there is no cached copy
 * to serve yet. A calm message and Try again, never a raw error.
 */
export default function LaunchPageError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("launch.public.error");
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto w-full max-w-5xl px-4 py-3">
          <Wordmark className="text-lg" />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center">
        <CircleAlertIcon aria-hidden="true" className="size-10 text-warning-text" />
        <h1 className="text-2xl font-bold text-heading">{t("title")}</h1>
        <p className="text-base text-muted-foreground">{t("description")}</p>
        <Button type="button" onClick={reset}>
          {t("retry")}
        </Button>
      </main>
    </div>
  );
}
