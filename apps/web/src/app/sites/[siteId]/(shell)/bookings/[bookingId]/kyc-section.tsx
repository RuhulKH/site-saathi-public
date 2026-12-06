"use client";

import type { KycPerson } from "@site-saathi/api/modules/kyc/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { BadgeCheckIcon, CircleAlertIcon, PencilIcon, ScrollTextIcon, UndoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { KycStatusText } from "@/components/domain/kyc-status";
import { MISSING_ITEM_KEYS } from "@/i18n/kyc-keys";
import { useTRPC } from "@/utils/trpc";

import { KycConsentDialog, KycWithdrawalDialog, type BuilderSettingsHref } from "./kyc-consent";
import { KycDocumentList, KycViewedBy } from "./kyc-documents";
import { CoApplicantActions, CoApplicantDetails, NoCoApplicantCard, NomineesCard } from "./kyc-parties";
import { KycPersonSheet } from "./kyc-person-sheet";
import { useRefreshKyc } from "./use-refresh-kyc";

export type BookingKyc = inferRouterOutputs<AppRouter>["kyc"]["forBooking"];
export type PersonKyc = BookingKyc["buyer"];

/** What the caller may do in the KYC section; the server checks each again. */
export type KycPermissions = {
  /** `customer.edit_kyc`: the person sheet, consent, and withdrawal. */
  canEdit: boolean;
  /** `customer.verify_kyc`: Verify on a complete person. */
  canVerify: boolean;
  /** `customer.view_kyc_documents` (builder admins): Open on each photo and the Viewed by list (AC-6, AC-7). */
  canViewDocuments: boolean;
  /** `booking.edit_parties`: add, change, or remove the co applicant, and edit the nominees (AC-12, AC-13). */
  canEditParties: boolean;
  /** Where to set the privacy contact, for builder admins and the super admin; null for anyone else. */
  builderSettingsHref: BuilderSettingsHref;
};

/** "Missing: Aadhaar back photo, consent" (AC-10), in `personKycStatus`'s order. */
export function useMissingText() {
  const t = useTranslations("kyc");
  return (missing: PersonKyc["missing"]) =>
    missing.length === 0
      ? null
      : t("status.missing", { items: missing.map((item) => t(MISSING_ITEM_KEYS[item])).join(", ") });
}

/** One label and value of a person card. */
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right text-heading">{children}</dd>
    </div>
  );
}

/**
 * The booking's KYC section (spec 0017, AC-1, AC-8, AC-10, AC-11) for builder admins and site staff
 * (`customer.view_kyc`), at `#kyc`: the booking's status, then the Buyer card with masked numbers, occupation, address,
 * photo slots, consent, and the verified stamp. Booking never waits for KYC, and KYC stays editable whatever the
 * booking's status.
 */
export function KycSection({
  siteId,
  bookingId,
  canEdit,
  canVerify = false,
  canViewDocuments = false,
  canEditParties = false,
  builderSettingsHref = null,
}: { siteId: string; bookingId: string } & Partial<KycPermissions> & { canEdit: boolean }) {
  const t = useTranslations("kyc");
  const trpc = useTRPC();
  const id = useId();
  const kyc = useQuery(trpc.kyc.forBooking.queryOptions({ siteId, bookingId }));
  const permissions: KycPermissions = { canEdit, canVerify, canViewDocuments, canEditParties, builderSettingsHref };
  const section = useRef<HTMLElement>(null);

  // The section mounts once the booking has loaded, after the browser's and the router's own `#kyc` scroll (the
  // counter's Add KYC now), so it brings itself into view.
  useEffect(() => {
    if (window.location.hash === "#kyc") section.current?.scrollIntoView({ block: "start" });
  }, []);

  return (
    <section ref={section} id="kyc" aria-labelledby={`${id}-title`} className="flex scroll-mt-24 flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div className="flex flex-col gap-1">
          <h2 id={`${id}-title`} className="text-lg font-semibold text-heading">
            {t("section.title")}
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">{t("section.description")}</p>
        </div>
        {kyc.data ? <KycStatusText status={kyc.data.status} /> : null}
      </div>
      {kyc.isPending ? (
        <>
          <p role="status" className="sr-only">
            {t("section.loading")}
          </p>
          <Skeleton className="h-56 rounded-xl" />
        </>
      ) : kyc.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("section.failed")}
            <Button variant="outline" onClick={() => void kyc.refetch()}>
              {t("section.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <PersonCard
            siteId={siteId}
            bookingId={bookingId}
            person="buyer"
            title={t("person.buyer")}
            editFor={t("person.editForBuyer")}
            kyc={kyc.data.buyer}
            permissions={permissions}
          />
          {kyc.data.coApplicant ? (
            <PersonCard
              siteId={siteId}
              bookingId={bookingId}
              person="co_applicant"
              title={t("person.coApplicant")}
              editFor={t("person.editForCoApplicant")}
              kyc={kyc.data.coApplicant.kyc}
              permissions={permissions}
              details={<CoApplicantDetails coApplicant={kyc.data.coApplicant} />}
              footer={
                canEditParties ? (
                  <CoApplicantActions
                    siteId={siteId}
                    bookingId={bookingId}
                    coApplicant={kyc.data.coApplicant}
                    partiesVersion={kyc.data.partiesVersion}
                  />
                ) : null
              }
            />
          ) : (
            <NoCoApplicantCard
              siteId={siteId}
              bookingId={bookingId}
              partiesVersion={kyc.data.partiesVersion}
              canEdit={canEditParties}
            />
          )}
          <NomineesCard
            siteId={siteId}
            bookingId={bookingId}
            nominees={kyc.data.nominees}
            partiesVersion={kyc.data.partiesVersion}
            canEdit={canEditParties}
          />
        </div>
      )}
    </section>
  );
}

function PersonCard({
  siteId,
  bookingId,
  person,
  title,
  editFor,
  kyc,
  permissions,
  details = null,
  footer = null,
}: {
  siteId: string;
  bookingId: string;
  person: KycPerson;
  title: string;
  editFor: string;
  kyc: PersonKyc;
  permissions: KycPermissions;
  /** The co applicant's own details, above their KYC. */
  details?: React.ReactNode;
  /** The co applicant's Edit details and Remove, at the end of their card. */
  footer?: React.ReactNode;
}) {
  const t = useTranslations("kyc");
  const id = useId();
  const missingText = useMissingText();
  const [editing, setEditing] = useState(false);
  const [consenting, setConsenting] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const missing = missingText(kyc.missing);
  const fresh = kyc.recordId === null && kyc.address === null;
  const { canEdit } = permissions;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h3 id={`${id}-title`}>{title}</h3>
        </CardTitle>
        {canEdit ? (
          <CardAction>
            <Button variant="outline" onClick={() => setEditing(true)}>
              <PencilIcon data-icon="inline-start" aria-hidden="true" />
              {kyc.recordId === null ? t("person.add") : t("person.edit")} <span className="sr-only">{editFor}</span>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <KycStatusText status={kyc.status} />
          {missing ? <p className="text-sm text-muted-foreground">{missing}</p> : null}
        </div>
        {details}
        {fresh ? <p className="text-sm text-muted-foreground">{t("person.noneYet")}</p> : null}
        <dl aria-labelledby={`${id}-title`} className="flex flex-col divide-y">
          <Row label={t("person.aadhaar")}>
            {kyc.aadhaar ? (
              <span className="tabular-nums">{kyc.aadhaar.masked}</span>
            ) : (
              <span className="text-muted-foreground">{t("person.notAdded")}</span>
            )}
          </Row>
          <Row label={t("person.pan")}>
            {kyc.pan ? (
              <span className="tabular-nums">{kyc.pan.masked}</span>
            ) : kyc.noPanForm60 ? (
              t("person.form60Given")
            ) : (
              <span className="text-muted-foreground">{t("person.notAdded")}</span>
            )}
          </Row>
          <Row label={t("person.occupation")}>
            {kyc.occupation ?? <span className="text-muted-foreground">{t("person.notAdded")}</span>}
          </Row>
          <Row label={t("person.address")}>
            {kyc.address ? (
              <span className="whitespace-pre-line">{kyc.address}</span>
            ) : (
              <span className="text-muted-foreground">{t("person.notAdded")}</span>
            )}
          </Row>
        </dl>
        <KycDocumentList kyc={kyc} />
        <ConsentBlock
          kyc={kyc}
          canEdit={canEdit}
          onConsent={() => setConsenting(true)}
          onWithdraw={() => setWithdrawing(true)}
        />
        <VerifyBlock
          siteId={siteId}
          bookingId={bookingId}
          person={person}
          kyc={kyc}
          canVerify={permissions.canVerify}
        />
        {permissions.canViewDocuments && kyc.recordId ? (
          <KycViewedBy siteId={siteId} bookingId={bookingId} person={person} />
        ) : null}
        {footer}
      </CardContent>
      {canEdit ? (
        <>
          <KycPersonSheet
            siteId={siteId}
            target={{ bookingId }}
            person={person}
            kyc={kyc}
            builderSettingsHref={permissions.builderSettingsHref}
            open={editing}
            onOpenChange={setEditing}
          />
          <KycConsentDialog
            open={consenting}
            onOpenChange={setConsenting}
            siteId={siteId}
            target={{ bookingId }}
            person={person}
            builderSettingsHref={permissions.builderSettingsHref}
          />
          <KycWithdrawalDialog
            open={withdrawing}
            onOpenChange={setWithdrawing}
            siteId={siteId}
            target={{ bookingId }}
            person={person}
          />
        </>
      ) : null}
    </Card>
  );
}

/** "Consent given {date} by {name}, notice version 1", or "Withdrawn, received {date}" (AC-8). */
function ConsentBlock({
  kyc,
  canEdit,
  onConsent,
  onWithdraw,
}: {
  kyc: PersonKyc;
  canEdit: boolean;
  onConsent: () => void;
  onWithdraw: () => void;
}) {
  const t = useTranslations("kyc");
  const { consent, lastWithdrawal } = kyc;
  const line = consent
    ? consent.method === "self"
      ? t("consentLine.givenSelf", { date: formatDate(consent.givenAt), version: consent.noticeVersion })
      : t("consentLine.given", {
          date: formatDate(consent.givenAt),
          name: consent.capturedBy.name ?? t("consentLine.unknownUser"),
          version: consent.noticeVersion,
        })
    : lastWithdrawal
      ? t("consentLine.withdrawn", { date: formatDate(new Date(lastWithdrawal.receivedOn)) })
      : t("consentLine.none");
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-3 py-2">
      <p className="flex items-center gap-2 text-sm text-heading">
        <ScrollTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {line}
      </p>
      {canEdit ? (
        consent ? (
          <Button variant="ghost" size="sm" onClick={onWithdraw}>
            <UndoIcon data-icon="inline-start" aria-hidden="true" />
            {t("withdrawal.open")}
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={onConsent}>
            {t("consent.open")}
          </Button>
        )
      ) : null}
    </div>
  );
}

/** "Verified by {name} on {date}", or Verify once the person is complete (AC-11). */
function VerifyBlock({
  siteId,
  bookingId,
  person,
  kyc,
  canVerify,
}: {
  siteId: string;
  bookingId: string;
  person: KycPerson;
  kyc: PersonKyc;
  canVerify: boolean;
}) {
  const t = useTranslations("kyc");
  const trpc = useTRPC();
  const verify = useMutation(trpc.kyc.verify.mutationOptions());
  const refresh = useRefreshKyc(siteId, { bookingId });

  if (kyc.verified) {
    return (
      <p className="flex items-center gap-2 text-sm font-semibold text-success-text">
        <BadgeCheckIcon className="size-4 shrink-0" aria-hidden="true" />
        {t("verify.line", {
          name: kyc.verified.by.name ?? t("verify.unknownUser"),
          date: formatDate(kyc.verified.at),
        })}
      </p>
    );
  }
  const ready = canVerify && kyc.status === "complete" && kyc.version !== null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="text-sm text-muted-foreground">{ready ? t("verify.hint") : t("verify.notYet")}</p>
      {ready ? (
        <Button
          size="sm"
          loading={verify.isPending}
          onClick={() =>
            verify.mutate(
              { siteId, bookingId, person, expectedVersion: kyc.version! },
              {
                onSuccess: (result) => {
                  void refresh();
                  if (result.outcome === "verified") toast.success(t("verify.done"));
                  else if (result.outcome === "stale") toast.error(t("verify.stale"));
                  else {
                    const items = result.missing.map((item) => t(MISSING_ITEM_KEYS[item])).join(", ");
                    toast.error(t("verify.notComplete", { items }));
                  }
                },
                onError: () => toast.error(t("verify.failed")),
              },
            )
          }
        >
          <BadgeCheckIcon data-icon="inline-start" aria-hidden="true" />
          {t("verify.button")}
        </Button>
      ) : null}
    </div>
  );
}
