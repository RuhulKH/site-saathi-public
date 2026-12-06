"use client";

import {
  LAUNCH_MISSING,
  movesFrom,
  REASON_MOVES,
  SITE_STATUSES,
  type LaunchMissing,
  type SiteMove,
  type SiteStatus,
} from "@site-saathi/api/modules/sites/rules";
import { formatDate } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Separator } from "@site-saathi/ui/components/separator";
import { cn } from "@site-saathi/ui/lib/utils";
import {
  ArrowRightIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleXIcon,
  MapIcon,
  PartyPopperIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { siteHref } from "@/components/shell/nav-config";
import { SITE_STATUS_MESSAGE_KEYS } from "@/i18n/access-keys";
import {
  LAUNCH_FIX_KEYS,
  LAUNCH_FIX_SEGMENTS,
  LAUNCH_NEED_KEYS,
  LAUNCH_WARNING_KEYS,
  MOVE_KEYS,
  STATUS_MEANING_KEYS,
  STEP_STATE_KEYS,
  type StepState,
} from "@/i18n/site-profile-keys";

import { DeleteSiteDialog } from "./delete-dialog";
import { MoveDialog } from "./move-dialog";
import type { SiteProfile } from "./profile-screen";

const STEP_ICONS = { done: CheckIcon, current: CircleDotIcon } as const;

/**
 * The five step path as an ordered list (AC-1, AC-21): each step says Done, Current, or Next in words beside its
 * icon, and the current one carries `aria-current="step"`.
 */
function StatusPath({ status }: { status: SiteStatus }) {
  const t = useTranslations("siteProfile.status");
  const profile = useTranslations("siteProfile");
  const words = useTranslations("dashboard");
  const current = SITE_STATUSES.indexOf(status);

  return (
    <ol aria-label={t("path")} className="grid grid-cols-1 gap-3 md:grid-cols-5 md:gap-0">
      {SITE_STATUSES.map((step, index) => {
        const state: StepState = index < current ? "done" : index === current ? "current" : "next";
        const Icon = state === "next" ? null : STEP_ICONS[state];
        return (
          <li
            key={step}
            aria-current={state === "current" ? "step" : undefined}
            className="relative flex items-center gap-3 md:flex-col md:items-start md:gap-2 md:pr-4"
          >
            {index < SITE_STATUSES.length - 1 ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute top-4 right-0 left-10 hidden h-0.5 md:block",
                  index < current ? "bg-primary" : "bg-border",
                )}
              />
            ) : null}
            <span
              aria-hidden="true"
              className={cn(
                "relative flex size-8 shrink-0 items-center justify-center rounded-full border-2 text-sm font-semibold tabular-nums",
                state === "done" && "border-primary bg-primary text-primary-foreground",
                state === "current" && "border-primary bg-accent text-accent-foreground",
                state === "next" && "border-input bg-card text-muted-foreground",
              )}
            >
              {Icon ? <Icon className="size-4" /> : index + 1}
            </span>
            <span className="flex flex-col">
              <span className={cn("text-heading", state === "current" ? "font-bold" : "font-semibold")}>
                {words(SITE_STATUS_MESSAGE_KEYS[step])}
              </span>
              <span className="text-sm text-muted-foreground">{profile(STEP_STATE_KEYS[state])}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** One row of the launch checklist: what Launch site needs, Ready or Missing in words, and the page that fixes it. */
function CheckRow({ siteId, need, ready }: { siteId: string; need: LaunchMissing; ready: boolean }) {
  const t = useTranslations("siteProfile");
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
      <span className="flex min-w-0 items-center gap-2.5">
        {ready ? (
          <CircleCheckIcon aria-hidden="true" className="size-5 shrink-0 text-success-text" />
        ) : (
          <CircleXIcon aria-hidden="true" className="size-5 shrink-0 text-destructive-text" />
        )}
        <span className="font-semibold text-heading">{t(LAUNCH_NEED_KEYS[need])}</span>
        <Badge variant={ready ? "success" : "destructive"}>
          {ready ? t("status.check.ready") : t("status.check.missing")}
        </Badge>
      </span>
      {ready ? null : (
        <Link
          href={siteHref(siteId, LAUNCH_FIX_SEGMENTS[need])}
          aria-label={t("status.fixLabel", { page: t(LAUNCH_FIX_KEYS[need]), need: t(LAUNCH_NEED_KEYS[need]) })}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {t(LAUNCH_FIX_KEYS[need])}
          <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
        </Link>
      )}
    </li>
  );
}

/** Pre launch: the checklist and the warnings, before Launch site (AC-11). */
function LaunchChecklist({
  siteId,
  admin,
  hintId,
}: {
  siteId: string;
  admin: NonNullable<SiteProfile["admin"]>;
  /** The hint a disabled Launch site button points to. */
  hintId: string;
}) {
  const t = useTranslations("siteProfile.status");
  const profile = useTranslations("siteProfile");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-checklist`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 id={`${id}-checklist`} className="text-base font-semibold text-heading">
          {t("checklist")}
        </h3>
        <p id={hintId} className="text-sm text-muted-foreground">
          {t("checklistHint")}
        </p>
      </div>
      <ul className="flex flex-col divide-y divide-border">
        {LAUNCH_MISSING.map((need) => (
          <CheckRow key={need} siteId={siteId} need={need} ready={!admin.missing.includes(need)} />
        ))}
      </ul>
      {admin.warnings.length > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>{t("warningsTitle")}</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>{t("warningsHint")}</p>
            <ul className="flex flex-col gap-1.5">
              {admin.warnings.map((warning) => (
                <li key={warning} className="flex flex-wrap items-center gap-2">
                  <Badge variant="warning">{t("check.warning")}</Badge>
                  <span>{profile(LAUNCH_WARNING_KEYS[warning])}</span>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}

/** Launched: what is still to sell, or that every plot is sold (AC-12). */
function UnsoldPlots({ plots }: { plots: { available: number; held: number } }) {
  const t = useTranslations("siteProfile.status");
  if (plots.available + plots.held === 0) {
    return (
      <Alert variant="success">
        <PartyPopperIcon aria-hidden="true" />
        <AlertTitle>{t("allSoldTitle")}</AlertTitle>
        <AlertDescription>{t("allSold")}</AlertDescription>
      </Alert>
    );
  }
  return (
    <dl className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <dt className="text-sm text-muted-foreground">{t("unsold")}</dt>
      <dd className="font-semibold text-heading tabular-nums">{t("unsoldCounts", plots)}</dd>
    </dl>
  );
}

/**
 * The status card (AC-1, AC-10 to AC-12, AC-16): the path, since when, what the status means, and for a builder admin
 * the moves from here, each behind a confirm dialog (Delete site too, while Draft). Launch site waits for the three
 * checks; Mark sold out for nothing to be Available or Held. The server checks both again under the site lock.
 */
export function StatusCard({ siteId, profile, canMove }: { siteId: string; profile: SiteProfile; canMove: boolean }) {
  const t = useTranslations("siteProfile");
  const words = useTranslations("dashboard");
  const id = useId();
  const { site, admin } = profile;
  const [open, setOpen] = useState(false);
  /**
   * The move the dialog shows, kept while it closes, with the status the admin saw when they pressed it: a live
   * refresh while the dialog is open must not move it, so another admin's move still answers `status_changed`.
   */
  const [shown, setShown] = useState<{ move: SiteMove; expectedStatus: SiteStatus; opening: number } | null>(null);
  const [deleting, setDeleting] = useState({ open: false, opening: 0 });
  const statusWord = words(SITE_STATUS_MESSAGE_KEYS[site.status]);
  // The forward move leads as the primary button; a step back (Undo launch) follows it.
  const moves = canMove
    ? movesFrom(site.status).toSorted((a, b) => Number(REASON_MOVES.has(a)) - Number(REASON_MOVES.has(b)))
    : [];

  const blockedBy = (move: SiteMove): string | null => {
    if (!admin) return null;
    if (move === "launch" && admin.missing.length > 0) return `${id}-checklist-hint`;
    if (move === "mark_sold_out" && admin.plots.available + admin.plots.held > 0) return `${id}-unsold-hint`;
    return null;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("status.title")}</h2>
        </CardTitle>
        <CardDescription>
          {t("status.since", { status: statusWord, date: formatDate(site.statusChangedAt) })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <StatusPath status={site.status} />
        <p className="text-base text-foreground">{t(STATUS_MEANING_KEYS[site.status])}</p>

        {canMove ? (
          <>
            <Separator />
            {site.status === "draft" ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">{t("status.draftNext")}</p>
                  <Link href={siteHref(siteId, "map")} className={buttonVariants({ variant: "outline" })}>
                    <MapIcon data-icon="inline-start" aria-hidden="true" />
                    {t("status.openMapSetup")}
                  </Link>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">{t("status.deleteHint")}</p>
                  <Button
                    variant="outline"
                    className="text-destructive-text"
                    onClick={() => setDeleting(({ opening }) => ({ open: true, opening: opening + 1 }))}
                  >
                    <Trash2Icon data-icon="inline-start" aria-hidden="true" />
                    {t("delete.button")}
                  </Button>
                </div>
              </div>
            ) : null}
            {site.status === "pre_launch" && admin ? (
              <LaunchChecklist siteId={siteId} admin={admin} hintId={`${id}-checklist-hint`} />
            ) : null}
            {site.status === "launched" && admin ? <UnsoldPlots plots={admin.plots} /> : null}

            {moves.length > 0 ? (
              <div className="flex flex-col gap-2">
                <div role="group" aria-label={t("status.moves")} className="flex flex-wrap items-center gap-3">
                  {moves.map((move, index) => {
                    const blocked = blockedBy(move);
                    return (
                      <Button
                        key={move}
                        variant={index === 0 ? "default" : "outline"}
                        disabled={blocked !== null}
                        aria-describedby={blocked ?? undefined}
                        onClick={() => {
                          setShown({ move, expectedStatus: site.status, opening: (shown?.opening ?? 0) + 1 });
                          setOpen(true);
                        }}
                      >
                        {t(MOVE_KEYS[move].button)}
                      </Button>
                    );
                  })}
                </div>
                {admin && site.status === "launched" && admin.plots.available + admin.plots.held > 0 ? (
                  <p id={`${id}-unsold-hint`} className="text-sm text-muted-foreground">
                    {t("status.unsoldHint")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </CardContent>
      {shown ? (
        <MoveDialog
          siteId={siteId}
          siteName={site.name}
          move={shown.move}
          expectedStatus={shown.expectedStatus}
          opening={shown.opening}
          open={open}
          onOpenChange={setOpen}
        />
      ) : null}
      {deleting.opening > 0 ? (
        <DeleteSiteDialog
          siteId={siteId}
          site={site}
          opening={deleting.opening}
          open={deleting.open}
          onOpenChange={(next) => setDeleting(({ opening }) => ({ open: next, opening }))}
        />
      ) : null}
    </Card>
  );
}
