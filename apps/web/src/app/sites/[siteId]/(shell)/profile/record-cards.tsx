"use client";

import { isIndianState, sharePctOf, sharesTotalOf, type Expiry } from "@site-saathi/api/modules/sites/rules";
import { formatDate } from "@site-saathi/i18n/format";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { cn } from "@site-saathi/ui/lib/utils";
import {
  CircleCheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  PencilIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { AreaText } from "@/components/domain/area-text";
import { APPROVAL_KIND_KEYS, STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";

import type { SiteProfile } from "./profile-screen";

// The Site profile's record (spec 0012, AC-1, AC-4 to AC-9), read only. A card with nothing filled in says so;
// a field with nothing in it says "Not added". Owners show only when `sites.profile` sent them (AC-18).

type Site = SiteProfile["site"];

/** Opens the card's edit sheet; only a builder admin gets one, and never on a Closed site (AC-2, AC-14). */
type OnEdit = (() => void) | undefined;

function RecordCard({
  title,
  description,
  onEdit,
  children,
}: {
  title: string;
  description: string;
  onEdit: OnEdit;
  children: React.ReactNode;
}) {
  const t = useTranslations("siteProfile.edit");
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
        {onEdit ? (
          <CardAction>
            <Button variant="outline" size="sm" onClick={onEdit}>
              <PencilIcon data-icon="inline-start" aria-hidden="true" />
              {t("button")} <span className="sr-only">{title}</span>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function NotAdded() {
  const t = useTranslations("siteProfile");
  return <span className="text-muted-foreground">{t("notAdded")}</span>;
}

/** One labelled value; an empty one says "Not added". */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 py-2 sm:grid-cols-[10rem_1fr] sm:gap-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-heading">{children ?? <NotAdded />}</dd>
    </div>
  );
}

export function DetailsCard({ site, onEdit }: { site: Site; onEdit: OnEdit }) {
  const t = useTranslations("siteProfile.details");
  return (
    <RecordCard title={t("title")} description={t("description")} onEdit={onEdit}>
      <dl className="flex flex-col divide-y divide-border">
        <Fact label={t("name")}>{site.name}</Fact>
        <Fact label={t("code")}>
          <span className="font-semibold tabular-nums">{site.code}</span>
        </Fact>
        <Fact label={t("slug")}>{site.slug}</Fact>
      </dl>
    </RecordCard>
  );
}

export function AddressCard({ site, onEdit }: { site: Site; onEdit: OnEdit }) {
  const t = useTranslations("siteProfile.address");
  const profile = useTranslations("siteProfile");
  const { address, location } = site;
  const state = address.state
    ? isIndianState(address.state)
      ? profile(STATE_MESSAGE_KEYS[address.state])
      : address.state
    : null;
  const empty = Object.values(address).every((part) => !part) && !location;

  return (
    <RecordCard title={t("title")} description={t("description")} onEdit={onEdit}>
      {empty ? (
        <NotAdded />
      ) : (
        <dl className="flex flex-col divide-y divide-border">
          <Fact label={t("line")}>{address.line}</Fact>
          <Fact label={t("locality")}>{address.locality}</Fact>
          <Fact label={t("taluka")}>{address.taluka}</Fact>
          <Fact label={t("district")}>{address.district}</Fact>
          <Fact label={t("state")}>{state}</Fact>
          <Fact label={t("pin")}>{address.pin ? <span className="tabular-nums">{address.pin}</span> : null}</Fact>
          <Fact label={t("location")}>
            {location ? (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="tabular-nums">{t("coordinates", location)}</span>
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hit-area focus-ring inline-flex items-center gap-1 font-semibold text-primary underline-offset-4 hover:underline"
                >
                  {t("openInMaps")}
                  <ExternalLinkIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only">{t("opensNewTab")}</span>
                </a>
              </span>
            ) : null}
          </Fact>
        </dl>
      )}
    </RecordCard>
  );
}

export function LandCard({ site, onEdit }: { site: Site; onEdit: OnEdit }) {
  const t = useTranslations("siteProfile.land");
  return (
    <RecordCard title={t("title")} description={t("description")} onEdit={onEdit}>
      <dl className="flex flex-col divide-y divide-border">
        <Fact label={t("totalArea")}>{site.totalAreaSqft ? <AreaText sqFt={Number(site.totalAreaSqft)} /> : null}</Fact>
        <Fact label={t("surveyNumbers")}>
          {site.surveyNumbers.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {site.surveyNumbers.map((number) => (
                <li key={number}>
                  <Badge variant="outline" className="tabular-nums">
                    {number}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </Fact>
      </dl>
    </RecordCard>
  );
}

const EXPIRY_ICONS = {
  valid: CircleCheckIcon,
  expiring: TriangleAlertIcon,
  today: TriangleAlertIcon,
  expired: CircleXIcon,
} as const;

const EXPIRY_TONES = {
  valid: "text-success-text",
  expiring: "text-warning-text",
  today: "text-warning-text",
  expired: "text-destructive-text",
} as const;

/** An approval's expiry in words with an icon, never color alone (AC-8, AC-21). */
function ExpiryText({ expiry }: { expiry: Expiry | null }) {
  const t = useTranslations("siteProfile.approvals");
  if (!expiry) return <span className="text-sm text-muted-foreground">{t("noExpiry")}</span>;
  const Icon = EXPIRY_ICONS[expiry.state];
  const date = formatDate(new Date(expiry.expiresOn));
  const words =
    expiry.state === "valid"
      ? t("expiry.valid", { date })
      : expiry.state === "expiring"
        ? t("expiry.expiring", { days: expiry.daysLeft })
        : expiry.state === "today"
          ? t("expiry.today")
          : t("expiry.expired", { date });
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm font-semibold", EXPIRY_TONES[expiry.state])}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {words}
    </span>
  );
}

export function ApprovalsCard({ approvals, onEdit }: { approvals: SiteProfile["approvals"]; onEdit: OnEdit }) {
  const t = useTranslations("siteProfile.approvals");
  const profile = useTranslations("siteProfile");
  const fixed = (["rera", "na_order", "layout_approval"] as const).map((kind) => ({
    kind,
    label: profile(APPROVAL_KIND_KEYS[kind]),
    row: approvals.find((approval) => approval.kind === kind) ?? null,
  }));
  const own = approvals
    .filter((approval) => approval.kind === "other")
    .map((row) => ({ kind: row.kind, label: row.label ?? "", row }));

  return (
    <RecordCard title={t("title")} description={t("description")} onEdit={onEdit}>
      <ul className="flex flex-col divide-y divide-border">
        {[...fixed, ...own].map(({ kind, label, row }) => (
          <li key={row?.id ?? kind} className="flex flex-col gap-1 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h3 className="flex items-center gap-2 font-semibold text-heading">
                <ShieldCheckIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                {label}
              </h3>
              {row ? <ExpiryText expiry={row.expiry} /> : null}
            </div>
            {row ? (
              <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <div className="flex gap-1.5">
                  <dt className="text-muted-foreground">{t("number")}</dt>
                  <dd className="font-semibold break-all text-heading tabular-nums">{row.number}</dd>
                </div>
                {row.issuedOn ? (
                  <div className="flex gap-1.5">
                    <dt className="text-muted-foreground">{t("issuedOn")}</dt>
                    <dd className="text-heading">{formatDate(new Date(row.issuedOn))}</dd>
                  </div>
                ) : null}
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">{profile("notAdded")}</p>
            )}
          </li>
        ))}
      </ul>
    </RecordCard>
  );
}

export function OwnersCard({ owners, onEdit }: { owners: NonNullable<SiteProfile["owners"]>; onEdit: OnEdit }) {
  const t = useTranslations("siteProfile.owners");
  const total = sharesTotalOf(owners);

  return (
    <RecordCard title={t("title")} description={t("description")} onEdit={onEdit}>
      {owners.length === 0 ? (
        <p className="text-muted-foreground">{t("none")}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <ul className="flex flex-col divide-y divide-border">
            {owners.map((owner) => (
              <li key={owner.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold break-words text-heading">{owner.name}</span>
                  <span className="text-sm text-muted-foreground">
                    {owner.canApproveReserved ? t("canApprove") : t("cannotApprove")}
                  </span>
                </span>
                <span className="font-semibold text-heading tabular-nums">{t("share", { share: owner.sharePct })}</span>
              </li>
            ))}
          </ul>
          <dl className="flex items-baseline justify-between gap-4 border-t pt-3">
            <dt className="font-semibold text-heading">{t("total")}</dt>
            <dd className="font-bold text-heading tabular-nums">{t("totalValue", { total: sharePctOf(total) })}</dd>
          </dl>
        </div>
      )}
    </RecordCard>
  );
}
