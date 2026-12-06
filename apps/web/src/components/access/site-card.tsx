import { Badge } from "@site-saathi/ui/components/badge";
import { buttonVariants } from "@site-saathi/ui/components/button";
import { cn } from "@site-saathi/ui/lib/utils";
import { Building2Icon, ChevronRightIcon, LandPlotIcon, PauseIcon, SettingsIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { siteHref } from "@/components/shell/nav-config";

/** One site in the picker: the whole card opens the site's dashboard. */
export function SiteCard({ id, name, detail }: { id: string; name: string; detail: string }) {
  return (
    <Link
      href={siteHref(id, "dashboard")}
      className="focus-ring group flex min-h-hit items-center gap-4 rounded-xl border bg-card p-4 shadow-card transition-colors hover:border-primary/40 hover:bg-accent/40"
    >
      <span
        aria-hidden="true"
        className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground"
      >
        <LandPlotIcon className="size-6" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-base font-semibold text-heading">{name}</span>
        <span className="truncate text-sm text-muted-foreground">{detail}</span>
      </span>
      <ChevronRightIcon
        aria-hidden="true"
        className="size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
      />
    </Link>
  );
}

/** One builder's sites in the picker, under the builder's name. */
export function BuilderSites({
  tenant,
  children,
  count,
  showSettings = false,
}: {
  tenant: { id: string; name: string; status: "active" | "suspended" };
  count: number;
  children: React.ReactNode;
  /** Spec 0017, AC-9: a link to Builder settings, for the builder's admins and the super admin. */
  showSettings?: boolean;
}) {
  const t = useTranslations("access.picker");
  const ts = useTranslations("sites.builderSettings");
  const headingId = `builder-${tenant.id}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Building2Icon aria-hidden="true" className="size-5 text-muted-foreground" />
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          {tenant.name}
        </h2>
        <span className="text-sm text-muted-foreground">{t("builderSites", { count })}</span>
        {tenant.status === "suspended" ? (
          <Badge variant="warning">
            <PauseIcon aria-hidden="true" />
            {t("suspended")}
          </Badge>
        ) : null}
        {showSettings ? (
          <Link
            href={`/builders/${tenant.id}/settings` as Route}
            className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "ml-auto")}
          >
            <SettingsIcon data-icon="inline-start" aria-hidden="true" />
            {ts("link")} <span className="sr-only">{ts("linkFor", { builder: tenant.name })}</span>
          </Link>
        ) : null}
      </div>
      <ul className="grid gap-3 md:grid-cols-2">{children}</ul>
    </section>
  );
}
