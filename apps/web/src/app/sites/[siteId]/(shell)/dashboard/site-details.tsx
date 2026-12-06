"use client";

import type { Role } from "@site-saathi/api/access/policy";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge, badgeVariants } from "@site-saathi/ui/components/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { cn } from "@site-saathi/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { siteHref } from "@/components/shell/nav-config";
import { ROLE_MESSAGE_KEYS, SITE_STATUS_MESSAGE_KEYS } from "@/i18n/access-keys";
import { useTRPC } from "@/utils/trpc";

/**
 * The site, read in the browser through `sites.get` (a site procedure): the client side of the
 * access path. A refusal swaps the whole frame for the forbidden view (AC-20).
 */
export function SiteDetails({
  siteId,
  roles,
  isSuperAdmin,
}: {
  siteId: string;
  roles: readonly Role[];
  isSuperAdmin: boolean;
}) {
  const t = useTranslations("dashboard");
  const access = useTranslations("access");
  const trpc = useTRPC();
  const site = useQuery(trpc.sites.get.queryOptions({ siteId }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("site.title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {site.isPending ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="sr-only">
              {t("site.loading")}
            </p>
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-5 w-40" />
          </div>
        ) : site.isError ? (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{t("site.failed")}</AlertDescription>
          </Alert>
        ) : (
          <dl className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">{t("site.status")}</dt>
              <dd>
                {/* Spec 0012, AC-1: the status opens the Site profile, where its path and moves are. */}
                <Link
                  href={siteHref(siteId, "profile")}
                  aria-label={t("site.openProfile", { status: t(SITE_STATUS_MESSAGE_KEYS[site.data.status]) })}
                  className={cn(badgeVariants({ variant: "secondary" }), "hit-area focus-ring hover:bg-border")}
                >
                  {t(SITE_STATUS_MESSAGE_KEYS[site.data.status])}
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
              </dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">{t("site.builder")}</dt>
              <dd className="text-base font-semibold text-heading">{site.data.tenant.name}</dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">{t("site.yourRoles")}</dt>
              <dd className="flex flex-wrap gap-2">
                {roles.map((role) => (
                  <Badge key={role} variant="outline">
                    {access(ROLE_MESSAGE_KEYS[role])}
                  </Badge>
                ))}
                {isSuperAdmin ? <Badge variant="info">{t("site.superAdmin")}</Badge> : null}
              </dd>
            </div>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}
