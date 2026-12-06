"use client";

import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon, CalendarXIcon, CircleAlertIcon, InfoIcon, PrinterIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { LaunchPass } from "@/components/domain/launch-pass";
import { PAGE_STATE_KEYS } from "@/i18n/launch-keys";
import { useTRPC } from "@/utils/trpc";

/**
 * The pass to print (spec 0018, AC-14), with Print and Back; the pass itself prints alone on one A5 page. Once the
 * launch is cancelled or closed it says so in place of the pass, with nothing to print, so an old link prints nothing.
 */
export function PassScreen({
  siteId,
  registrationId,
  backSegment,
}: {
  siteId: string;
  registrationId: string;
  backSegment: "launch" | "registration";
}) {
  const t = useTranslations("launch.pass");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const pass = useQuery(trpc.registrations.pass.queryOptions({ siteId, registrationId }));
  const back = (
    <Link href={`/sites/${siteId}/${backSegment}` as Route} className={buttonVariants({ variant: "outline" })}>
      <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
      {t("back")}
    </Link>
  );

  if (pass.isPending) {
    return (
      <>
        <PageHeader className="print:hidden" title={t("title")} />
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="mx-auto h-[36rem] w-full max-w-[148mm] rounded-xl" />
      </>
    );
  }
  if (pass.isError) {
    return (
      <>
        <PageHeader className="print:hidden" title={t("title")} actions={back} />
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("failed")}
            <Button type="button" variant="outline" onClick={() => void pass.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }
  if (pass.data.outcome === "registration_closed") {
    return (
      <>
        <PageHeader className="print:hidden" title={t("title")} actions={back} />
        <Alert variant="info">
          <CalendarXIcon aria-hidden="true" />
          <AlertTitle>{tl(PAGE_STATE_KEYS[pass.data.reason])}</AlertTitle>
          <AlertDescription>{t("void")}</AlertDescription>
        </Alert>
      </>
    );
  }
  if (pass.data.outcome === "no_selections") {
    return (
      <>
        <PageHeader className="print:hidden" title={t("title")} actions={back} />
        <Alert variant="info">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>{t("noSelections")}</AlertDescription>
        </Alert>
      </>
    );
  }

  const { outcome: _outcome, ...view } = pass.data;
  return (
    <>
      <PageHeader
        className="print:hidden"
        title={t("pageTitle", { number: view.number })}
        description={t("pageDescription")}
        actions={
          <>
            {back}
            <Button type="button" onClick={() => window.print()}>
              <PrinterIcon data-icon="inline-start" aria-hidden="true" />
              {t("print")}
            </Button>
          </>
        }
      />
      <LaunchPass {...view} />
    </>
  );
}
