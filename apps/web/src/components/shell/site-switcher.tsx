"use client";

import type { SiteStatus } from "@site-saathi/api/modules/sites/rules";
import { Button } from "@site-saathi/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@site-saathi/ui/components/dropdown-menu";
import { CheckIcon, ChevronsUpDownIcon, LayoutGridIcon, MapPinIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { siteHref } from "./nav-config";

export type SwitcherSite = { id: string; name: string; tenantId: string; status: SiteStatus };
export type SwitcherTenant = { id: string; name: string };

/**
 * The current site in the top bar. With more than one site (or for the super admin) it opens a
 * menu of the user's sites grouped by builder, plus the full picker (AC-20). Closed sites come last in
 * their builder's group, marked Closed in words (spec 0012, AC-14).
 */
export function SiteSwitcher({
  current,
  sites,
  tenants,
  showAllSites,
}: {
  current: { id: string; name: string };
  sites: readonly SwitcherSite[];
  tenants: readonly SwitcherTenant[];
  showAllSites: boolean;
}) {
  const t = useTranslations("access.switcher");

  if (sites.length <= 1 && !showAllSites) {
    return (
      <span className="hidden max-w-xs items-center gap-2 text-base font-semibold text-heading md:flex">
        <MapPinIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <span className="sr-only">{t("currentSite", { site: current.name })}</span>
        <span aria-hidden="true" className="truncate">
          {current.name}
        </span>
      </span>
    );
  }

  const groups = tenants
    .map((tenant) => ({
      tenant,
      // A stable sort: each part keeps the name order access.me gave.
      sites: sites
        .filter((site) => site.tenantId === tenant.id)
        .toSorted((a, b) => Number(a.status === "closed") - Number(b.status === "closed")),
    }))
    .filter((group) => group.sites.length > 0);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            className="max-w-44 justify-start md:max-w-xs"
            aria-label={t("trigger", { site: current.name })}
          />
        }
      >
        <MapPinIcon aria-hidden="true" className="text-muted-foreground" />
        <span className="truncate">{current.name}</span>
        <ChevronsUpDownIcon aria-hidden="true" className="ml-auto text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        {groups.map(({ tenant, sites: tenantSites }) => (
          <DropdownMenuGroup key={tenant.id}>
            <DropdownMenuLabel>{tenant.name}</DropdownMenuLabel>
            {tenantSites.map((site) => {
              const isCurrent = site.id === current.id;
              return (
                <DropdownMenuItem key={site.id} render={<Link href={siteHref(site.id, "dashboard")} />}>
                  <span className="truncate">{site.name}</span>
                  {site.status === "closed" ? (
                    <span className="shrink-0 text-sm text-muted-foreground">{t("closed")}</span>
                  ) : null}
                  {isCurrent ? (
                    <>
                      <CheckIcon aria-hidden="true" className="ml-auto" />
                      <span className="sr-only">{t("current")}</span>
                    </>
                  ) : null}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        ))}
        {showAllSites ? (
          <>
            {groups.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem render={<Link href="/sites" />}>
              <LayoutGridIcon aria-hidden="true" />
              {t("allSites")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
