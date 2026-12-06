"use client";

import { formatMoney } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useSiteEvents } from "@/lib/site-events";
import { useTRPC } from "@/utils/trpc";

import type { BuilderSettingsHref } from "../bookings/[bookingId]/kyc-consent";
import { FeeResult } from "./fee-result";
import { RegisterBuyer } from "./register-buyer";
import { RegistrationsList } from "./registrations-list";
import { RegistrationSheet } from "./registration-sheet";
import { SetupCard, type LaunchOverview } from "./setup-card";
import type { FeeRecorded } from "./take-fee";

/** The server render's data is fresh; the live stream keeps it so after. */
const HYDRATED_STALE_MS = 60_000;

/**
 * The Launch screen (spec 0018, AC-1 to AC-4, AC-10 to AC-15): the launch setup, then the registrations, with Register
 * a buyer opening each registration's sheet. A fee just taken shows its receipt in place of the screen, so it prints
 * alone. Live `launch.changed` and `registrations.changed` events keep it current.
 */
export function LaunchScreen({
  siteId,
  canManage,
  canRegister,
  canTakeFee,
  canEditKyc,
  builderSettingsHref,
}: {
  siteId: string;
  canManage: boolean;
  canRegister: boolean;
  canTakeFee: boolean;
  canEditKyc: boolean;
  builderSettingsHref: BuilderSettingsHref;
}) {
  const t = useTranslations("launch.page");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const overview = useQuery({ ...trpc.launches.get.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });
  const [registering, setRegistering] = useState(false);
  const [openRegistration, setOpenRegistration] = useState<string | null>(null);
  const [feeResult, setFeeResult] = useState<FeeRecorded | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.launches.get.queryKey({ siteId }) });
    void queryClient.invalidateQueries({ queryKey: trpc.registrations.detail.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.registrations.list.pathKey() });
  };
  useSiteEvents(siteId, {
    onEvent: (event) => {
      if (event.type === "launch.changed" || event.type === "registrations.changed") refresh();
    },
    onSync: refresh,
  });

  if (feeResult) {
    return <FeeResult siteId={siteId} result={feeResult} onBack={() => setFeeResult(null)} />;
  }
  if (overview.isPending) {
    return (
      <div className="flex flex-col gap-6">
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="h-96 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
      </div>
    );
  }
  if (overview.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("failed")}
          <Button type="button" variant="outline" onClick={() => void overview.refetch()}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const { launch, ended } = overview.data;
  return (
    <div className="flex flex-col gap-6">
      <SetupCard
        siteId={siteId}
        overview={overview.data}
        canManage={canManage}
        builderSettingsHref={builderSettingsHref}
        onReload={refresh}
      />
      <RegistrationsCard
        siteId={siteId}
        overview={overview.data}
        canRegister={canRegister && launch?.status === "published" && !ended}
        onRegister={() => setRegistering(true)}
        onOpen={setOpenRegistration}
      />
      {canRegister ? (
        <RegisterBuyer
          siteId={siteId}
          open={registering}
          onOpenChange={setRegistering}
          onRegistered={(registrationId) => {
            setRegistering(false);
            setOpenRegistration(registrationId);
          }}
        />
      ) : null}
      {launch ? (
        <RegistrationSheet
          siteId={siteId}
          registrationId={openRegistration}
          launch={launch}
          now={overview.data.now}
          canTakeFee={canTakeFee && !ended}
          canEditKyc={canEditKyc}
          canReissue={canRegister && !ended}
          builderSettingsHref={builderSettingsHref}
          onOpenChange={(open) => {
            if (!open) setOpenRegistration(null);
          }}
          onFeeRecorded={(result) => {
            setOpenRegistration(null);
            setFeeResult(result);
          }}
        />
      ) : null}
    </div>
  );
}

/** The registrations' totals (AC-15) and Register a buyer (AC-10). */
function RegistrationsCard({
  siteId,
  overview,
  canRegister,
  onRegister,
  onOpen,
}: {
  siteId: string;
  overview: LaunchOverview;
  canRegister: boolean;
  onRegister: () => void;
  onOpen: (registrationId: string) => void;
}) {
  const t = useTranslations("launch.registrations");
  const titleId = useId();
  const { totals, launch } = overview;
  const tiles = [
    { label: t("totals.registrations"), value: String(totals.registrations) },
    { label: t("totals.withFee"), value: String(totals.withFee) },
    { label: t("totals.selectionsSold"), value: String(totals.selectionsSold) },
    { label: t("totals.feesCollected"), value: formatMoney(totals.feesPaise) },
  ];
  return (
    <Card aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle id={titleId} className="flex items-center gap-2">
          <UsersIcon aria-hidden="true" className="size-5 text-primary" />
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
        {canRegister ? (
          <CardAction>
            <Button type="button" onClick={onRegister}>
              <UserPlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("registerBuyer")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {tiles.map((tile) => (
            <div key={tile.label} className="flex flex-col gap-1 rounded-lg border bg-muted p-4">
              <dt className="text-sm text-muted-foreground">{tile.label}</dt>
              <dd className="text-2xl font-bold text-heading tabular-nums">{tile.value}</dd>
            </div>
          ))}
        </dl>
        {overview.ended ? <p className="text-sm text-muted-foreground">{t("readOnly")}</p> : null}
        {launch && launch.status !== "draft" ? (
          <RegistrationsList siteId={siteId} launchId={launch.id} onOpen={onOpen} />
        ) : (
          <p className="text-sm text-muted-foreground">{t("notPublished")}</p>
        )}
      </CardContent>
    </Card>
  );
}
