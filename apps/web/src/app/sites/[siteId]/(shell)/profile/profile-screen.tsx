"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { LIST_REFETCH_THROTTLE_MS, useTrailingThrottle } from "@/lib/live-plots";
import { useSiteEvents } from "@/lib/site-events";
import { useTRPC } from "@/utils/trpc";

import { AddressEditor } from "./address-editor";
import { ApprovalsEditor } from "./approvals-editor";
import { DetailsEditor } from "./details-editor";
import { HoldsCard, HoldsEditor } from "./holds-editor";
import { LandEditor } from "./land-editor";
import { OwnersEditor } from "./owners-editor";
import { AddressCard, ApprovalsCard, DetailsCard, LandCard, OwnersCard } from "./record-cards";
import { StatusCard } from "./status-card";

export type SiteProfile = inferRouterOutputs<AppRouter>["sites"]["profile"];

/** The cards an admin edits, each in its own sheet (AC-2). */
type EditCard = "details" | "address" | "land" | "approvals" | "owners" | "holds";

/**
 * The Site profile screen (spec 0012, AC-1, AC-17): the status card, then the record. It reads the profile again
 * when an admin moves the status, when a map publish or a price list taking effect changes the launch check, and,
 * at most twice a second, on plot updates, which carry the automatic return to Launched and the plot counts.
 */
export function ProfileScreen({ siteId, canMove }: { siteId: string; canMove: boolean }) {
  const t = useTranslations("siteProfile.page");
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
  const profile = useQuery(trpc.sites.profile.queryOptions({ siteId }));
  const [edit, setEdit] = useState<{ card: EditCard; opening: number; open: boolean }>({
    card: "details",
    opening: 0,
    open: false,
  });

  const refetch = () => {
    for (const queryKey of [trpc.sites.profile.pathKey(), trpc.sites.get.pathKey()]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
  const refetchSoon = useTrailingThrottle(
    refetch,
    LIST_REFETCH_THROTTLE_MS,
    () => queryClient.isFetching({ queryKey: trpc.sites.profile.pathKey() }) > 0,
  );
  useSiteEvents(siteId, {
    onEvent: (event) => {
      if (event.type === "plot.status") refetchSoon();
      else if (event.type === "site.status_changed") {
        refetch();
        // The server rendered site switcher shows the status too (Closed last, AC-14, AC-17).
        router.refresh();
      } else if (event.type === "map.published" || (event.type === "prices.changed" && event.scope === "in_force")) {
        refetch();
      }
    },
    onSync: refetch,
  });

  if (profile.isPending) {
    return (
      <div className="flex flex-col gap-6" aria-busy="true">
        <span className="sr-only" role="status">
          {t("loading")}
        </span>
        <Skeleton className="h-72 rounded-xl" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Skeleton className="h-48 rounded-xl" />
          <Skeleton className="h-48 rounded-xl" />
        </div>
      </div>
    );
  }
  if (profile.isError) {
    return (
      <Alert variant="destructive" role="alert">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {t("failed")}
          <Button variant="outline" size="sm" onClick={() => void profile.refetch()}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const data = profile.data;
  const { admin } = data;
  // Only a builder admin reads `admin`; a Closed site's record does not change (AC-2, AC-14).
  const editable = admin !== undefined && data.site.status !== "closed";
  const startEdit = (card: EditCard) =>
    editable ? () => setEdit((last) => ({ card, opening: last.opening + 1, open: true })) : undefined;
  const editor = {
    siteId,
    open: edit.open,
    onOpenChange: (open: boolean) => setEdit((last) => ({ ...last, open })),
  };
  const key = `${edit.card}-${edit.opening}`;

  return (
    <div className="flex flex-col gap-6">
      <StatusCard siteId={siteId} profile={data} canMove={canMove} />
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <DetailsCard site={data.site} onEdit={startEdit("details")} />
        <AddressCard site={data.site} onEdit={startEdit("address")} />
        <LandCard site={data.site} onEdit={startEdit("land")} />
        <ApprovalsCard approvals={data.approvals} onEdit={startEdit("approvals")} />
        {data.owners ? <OwnersCard owners={data.owners} onEdit={startEdit("owners")} /> : null}
        <HoldsCard rules={data.holdRules} onEdit={startEdit("holds")} />
      </div>

      {/* Each opening starts a new form from the profile as read; a closing sheet keeps its last one. */}
      {admin && edit.opening > 0 ? (
        edit.card === "details" ? (
          <DetailsEditor key={key} {...editor} site={data.site} admin={admin} />
        ) : edit.card === "address" ? (
          <AddressEditor key={key} {...editor} site={data.site} />
        ) : edit.card === "land" ? (
          <LandEditor key={key} {...editor} site={data.site} />
        ) : edit.card === "approvals" ? (
          <ApprovalsEditor key={key} {...editor} approvals={data.approvals} today={data.today} />
        ) : edit.card === "holds" ? (
          <HoldsEditor key={key} {...editor} rules={data.holdRules} />
        ) : (
          <OwnersEditor key={key} {...editor} owners={data.owners ?? []} candidates={admin.ownerCandidates} />
        )
      ) : null}
    </div>
  );
}
