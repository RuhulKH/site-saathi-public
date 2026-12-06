"use client";

import { isAllowed, type Action, type Mode } from "@site-saathi/api/access/policy";
import { AppShell, type AppShellNavItem } from "@site-saathi/ui/components/app-shell";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import { LandPlotIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import { AccessFailureView } from "@/components/access/access-views";
import { UserMenu } from "@/components/user-menu";
import { accessFailures } from "@/lib/access-errors";
import { useDecidableCount } from "@/lib/use-decidable-count";

import { NAV_ITEMS, navItemsFor, siteHref } from "./nav-config";
import { SiteSwitcher, type SwitcherSite, type SwitcherTenant } from "./site-switcher";
import { StatusFrame } from "./status-frame";

export function ShellLink({ href, ...props }: React.ComponentProps<"a"> & { href: string }) {
  return <Link href={href as Route} {...props} />;
}

export function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-10 items-center justify-center rounded-xl bg-warning text-warning-foreground"
    >
      <LandPlotIcon className="size-6" />
    </span>
  );
}

export type AppFrameProps = {
  site: { id: string; name: string };
  /** The user's sites and builders, for the switcher. */
  sites: readonly SwitcherSite[];
  tenants: readonly SwitcherTenant[];
  isSuperAdmin: boolean;
  /** `access.me`'s modes for this site; nav items show by action. */
  actions: Partial<Record<Action, Mode>>;
  children: React.ReactNode;
};

/**
 * The frame around every screen of one site: the shell with the items the user's actions allow,
 * and the site switcher. When a client call comes back FORBIDDEN or NOT_FOUND, the matching full
 * page view replaces the frame until the user navigates (AC-20).
 */
export function AppFrame({ site, sites, tenants, isSuperAdmin, actions, children }: AppFrameProps) {
  const t = useTranslations("nav");
  const common = useTranslations("common");
  const pathname = usePathname();
  const reported = useSyncExternalStore(accessFailures.subscribe, accessFailures.get, accessFailures.getServer);
  const failure = reported?.path === pathname ? reported : null;

  useEffect(() => {
    accessFailures.clear();
  }, [pathname]);
  // Spec 0014, AC-9: the Requests item counts the open requests this user may decide, live.
  const decidable = useDecidableCount(site.id, isAllowed(actions["reserved_booking.decide"] ?? "none"));

  if (failure) {
    return (
      <StatusFrame>
        <AccessFailureView failure={failure} />
      </StatusFrame>
    );
  }

  const shellItems: AppShellNavItem[] = navItemsFor(NAV_ITEMS, actions).map((item) => {
    const href = siteHref(site.id, item.segment);
    return {
      id: item.id,
      label: t(item.labelKey),
      href,
      icon: item.icon,
      active: pathname === href || pathname.startsWith(`${href}/`),
      badge:
        item.id === "requests" && decidable > 0
          ? { count: decidable, label: t("badge.requestsToDecide", { count: decidable }) }
          : undefined,
    };
  });

  return (
    <AppShell
      items={shellItems}
      linkComponent={ShellLink}
      brand={<Wordmark />}
      brandMark={<BrandMark />}
      headerActions={
        <>
          <SiteSwitcher current={site} sites={sites} tenants={tenants} showAllSites={isSuperAdmin} />
          <UserMenu />
        </>
      }
      labels={{
        skipToContent: common("skipToContent"),
        navigation: t("navigation"),
        more: t("more"),
        close: common("close"),
      }}
    >
      {children}
    </AppShell>
  );
}
