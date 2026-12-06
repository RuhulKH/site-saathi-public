"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { cn } from "@site-saathi/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { BadgeIndianRupeeIcon, CircleAlertIcon, FilePenLineIcon, InfoIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { isSiteClosed } from "@/lib/map-errors";
import { useSiteEvents } from "@/lib/site-events";
import { useTRPC } from "@/utils/trpc";

import { DraftEditor } from "./draft-editor";
import { PriceHistory } from "./price-history";
import { RateCard } from "./rate-card";
import { UpcomingCard } from "./upcoming-card";

type Overview = inferRouterOutputs<AppRouter>["prices"]["overview"];

/** The overview changes only through `prices.changed`, so the server rendered copy stays fresh a while. */
const HYDRATED_STALE_MS = 60_000;

/**
 * The Prices page (spec 0010, AC-1): the list in force, how prices reach plots, and for builder admins
 * the draft and its editor. `prices.changed` keeps it current, so a second admin sees a start, a save,
 * or a publish without reloading (AC-7).
 */
export function PricesScreen({ siteId, canEdit }: { siteId: string; canEdit: boolean }) {
  const t = useTranslations("prices");
  const tCommon = useTranslations("common");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const overview = useQuery({ ...trpc.prices.overview.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });

  useSiteEvents(siteId, {
    onEvent: (event) => {
      if (event.type !== "prices.changed") return;
      void queryClient.invalidateQueries({ queryKey: trpc.prices.overview.queryKey({ siteId }) });
      void queryClient.invalidateQueries({ queryKey: trpc.prices.version.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.prices.history.pathKey() });
    },
    onSync: () => void queryClient.invalidateQueries({ queryKey: trpc.prices.overview.queryKey({ siteId }) }),
  });

  if (overview.isPending) {
    return (
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" aria-busy="true">
        <span className="sr-only" role="status">
          {t("loading")}
        </span>
        <Skeleton className="h-80 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    );
  }
  if (overview.isError) {
    return (
      <Alert variant="destructive" role="alert">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {tCommon("loadFailed")}
          <Button variant="outline" size="sm" onClick={() => void overview.refetch()}>
            {tCommon("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const { inForce, upcoming, draft } = overview.data;
  // A new draft copies the highest published version: the upcoming one when there is one.
  const copyFrom = upcoming ?? inForce;

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex flex-col gap-6">
        <InForceCard inForce={inForce} />
        {upcoming ? <UpcomingCard siteId={siteId} upcoming={upcoming} canEdit={canEdit} /> : null}
      </div>
      <AboutCard />
      {canEdit ? (
        <section aria-labelledby="prices-draft-title" className="flex flex-col gap-4 lg:col-span-2">
          <h2 id="prices-draft-title" className="text-xl font-semibold text-heading">
            {t("draft.title")}
          </h2>
          {draft ? (
            <DraftEditor key={draft.id} siteId={siteId} draftId={draft.id} />
          ) : (
            <NoDraft siteId={siteId} copyFromVersion={copyFrom?.version ?? null} />
          )}
        </section>
      ) : null}
      <PriceHistory siteId={siteId} className="lg:col-span-2" />
    </div>
  );
}

function InForceCard({ inForce }: { inForce: Overview["inForce"] }) {
  const t = useTranslations("prices");

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle className="text-lg font-semibold text-heading">{t("inForce.title")}</CardTitle>
          {inForce ? <Badge variant="secondary">{t("version", { version: inForce.version })}</Badge> : null}
        </div>
        {inForce?.effectiveFrom ? (
          <CardDescription>
            {t("inForce.since", { date: formatDateTime(inForce.effectiveFrom) })}
            {inForce.publishedByName ? <> {t("inForce.publishedBy", { name: inForce.publishedByName })}</> : null}
          </CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {inForce ? (
          <>
            {inForce.note ? (
              <p className="rounded-lg bg-muted px-3 py-2 text-base text-heading">
                <span className="sr-only">{t("rateCard.note")} </span>
                {inForce.note}
              </p>
            ) : null}
            <RateCard
              baseRatePaisePerSqft={inForce.baseRatePaisePerSqft}
              premiums={inForce.premiums}
              charges={inForce.charges}
            />
          </>
        ) : (
          <Empty className="border-0 p-0 md:p-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BadgeIndianRupeeIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("inForce.noneTitle")}</EmptyTitle>
              <EmptyDescription>{t("inForce.noneDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

/** What publishing does and does not touch, so an admin publishes knowing it. */
function AboutCard() {
  const t = useTranslations("prices");
  const points = [t("about.inForce"), t("about.booked"), t("about.held"), t("about.rounding")];

  return (
    <Card size="sm" className="bg-muted/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base font-semibold text-heading">
          <InfoIcon aria-hidden="true" className="size-5 text-primary" />
          {t("about.title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-base text-foreground marker:text-muted-foreground">
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function NoDraft({ siteId, copyFromVersion }: { siteId: string; copyFromVersion: number | null }) {
  const t = useTranslations("prices");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const start = useMutation(
    trpc.prices.startDraft.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.prices.overview.queryKey({ siteId }) }),
      onError: (error) => toast.error(t(isSiteClosed(error) ? "siteClosed" : "draft.startFailed")),
    }),
  );

  return (
    <Card>
      <CardContent>
        <Empty className={cn("border-0 p-0 md:p-0")}>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FilePenLineIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>{t("draft.noneTitle")}</EmptyTitle>
            <EmptyDescription>
              {copyFromVersion === null ? t("draft.noneBlank") : t("draft.noneCopy", { version: copyFromVersion })}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button loading={start.isPending} onClick={() => start.mutate({ siteId })}>
              {start.isPending ? (
                t("draft.starting")
              ) : (
                <>
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  {t("draft.start")}
                </>
              )}
            </Button>
          </EmptyContent>
        </Empty>
      </CardContent>
    </Card>
  );
}
