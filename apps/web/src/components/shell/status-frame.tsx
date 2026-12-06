import { Wordmark } from "@site-saathi/ui/components/wordmark";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { UserMenu } from "@/components/user-menu";

/**
 * The frame for screens outside one site: the site picker, "no access yet", not found, and the
 * forbidden and suspended screens. The wordmark leads back to the landing page.
 */
export function StatusFrame({ children }: { children: React.ReactNode }) {
  const common = useTranslations("common");

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <a
        href="#main"
        className="focus-ring sr-only z-[60] rounded-lg bg-primary px-4 py-3 font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {common("skipToContent")}
      </a>
      <header className="sticky top-0 z-20 border-b bg-card/95 backdrop-blur print:hidden">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between gap-4 px-4 md:px-6">
          <Link href="/" className="focus-ring flex min-h-hit items-center rounded-lg">
            <Wordmark />
          </Link>
          <UserMenu />
        </div>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 outline-none md:px-6 md:py-12"
      >
        {children}
      </main>
      <footer className="border-t bg-card print:hidden">
        <p className="mx-auto w-full max-w-5xl px-4 py-6 text-sm text-muted-foreground md:px-6">
          {common("appDescription")}
        </p>
      </footer>
    </div>
  );
}
