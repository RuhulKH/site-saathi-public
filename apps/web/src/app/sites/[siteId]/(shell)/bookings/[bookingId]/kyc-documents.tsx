"use client";

import { slotsOf, type KycDocumentType, type KycPerson } from "@site-saathi/api/modules/kyc/rules";
import { formatDate } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@site-saathi/ui/components/dialog";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDownIcon, CircleAlertIcon, EyeIcon, FileTextIcon, ShieldAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { DateTimeText } from "@/components/domain/date-time-text";
import { SLOT_KEYS } from "@/i18n/kyc-keys";
import { useTRPC } from "@/utils/trpc";

import type { PersonKyc } from "./kyc-section";

type OpenDocument = { type: KycDocumentType; fileId: string };

/**
 * A person's photo slots on their card (spec 0017, AC-5, AC-6): "Not uploaded" or "Uploaded {date}", and for those who
 * may open photos (builder admins, the customer for their own) an Open that shows an image in a dialog or a PDF in a
 * new tab. Staff never see the photo after upload.
 */
export function KycDocumentList({ kyc }: { kyc: PersonKyc }) {
  const t = useTranslations("kyc.slots");
  const tk = useTranslations("kyc");
  const tv = useTranslations("kyc.viewer");
  const id = useId();
  const [open, setOpen] = useState<OpenDocument | null>(null);
  const slots = slotsOf({ hasPan: kyc.pan !== null, noPanForm60: kyc.noPanForm60 });
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <h4 id={`${id}-title`} className="text-sm font-semibold text-heading">
        {t("title")}
      </h4>
      <ul className="flex flex-col divide-y rounded-lg border">
        {slots.map((type) => {
          const slot = kyc.documents[type];
          const name = tk(SLOT_KEYS[type]);
          return (
            <li key={type} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2">
              <span className="flex flex-col">
                <span className="text-heading">{name}</span>
                <span className="text-sm text-muted-foreground">
                  {slot ? t("uploaded", { date: formatDate(slot.uploadedAt) }) : t("notUploaded")}
                </span>
              </span>
              {slot?.fileId ? (
                slot.mime === "application/pdf" ? (
                  <a
                    href={`/files/${slot.fileId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                    aria-describedby={`${id}-recorded`}
                  >
                    <FileTextIcon data-icon="inline-start" aria-hidden="true" />
                    {tv("pdf")} <span className="sr-only">{name}</span>
                  </a>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => setOpen({ type, fileId: slot.fileId! })}>
                    <EyeIcon data-icon="inline-start" aria-hidden="true" />
                    {t("open")} <span className="sr-only">{name}</span>
                  </Button>
                )
              ) : null}
            </li>
          );
        })}
      </ul>
      {slots.some((type) => kyc.documents[type]?.fileId) ? (
        <p id={`${id}-recorded`} className="text-sm text-muted-foreground">
          {tv("recorded")}
        </p>
      ) : null}
      <KycPhotoViewer document={open} onClose={() => setOpen(null)} />
    </section>
  );
}

/** An opened KYC image (AC-6, AC-7): served decrypted by `GET /files/:id`, which records the view first. */
function KycPhotoViewer({ document, onClose }: { document: OpenDocument | null; onClose: () => void }) {
  const t = useTranslations("kyc");
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const name = document ? t(SLOT_KEYS[document.type]) : "";
  return (
    <Dialog open={document !== null} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent closeLabel={t("viewer.close")} className="md:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription className="flex items-center gap-1.5">
            <ShieldAlertIcon className="size-4 shrink-0" aria-hidden="true" />
            {t("viewer.recorded")}
          </DialogDescription>
        </DialogHeader>
        {document && failedFor === document.fileId ? (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{t("viewer.loadFailed")}</AlertDescription>
          </Alert>
        ) : document ? (
          // Served decrypted and never cached (Cache-Control: no-store); next/image would cache a copy.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/files/${document.fileId}`}
            alt={t("viewer.alt", { document: name })}
            className="max-h-[70svh] w-full rounded-lg border bg-muted object-contain"
            onError={() => setFailedFor(document.fileId)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Who opened a person's KYC photos (AC-7), for builder admins: a disclosure that loads the latest views only when
 * opened, newest first, with Load more.
 */
export function KycViewedBy({ siteId, bookingId, person }: { siteId: string; bookingId: string; person: KycPerson }) {
  const t = useTranslations("kyc");
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={shown}
          aria-controls={`${id}-views`}
          onClick={() => setShown((current) => !current)}
        >
          <ChevronDownIcon
            data-icon="inline-start"
            aria-hidden="true"
            className={shown ? "rotate-180 transition-transform" : "transition-transform"}
          />
          {t("viewedBy.show")}
        </Button>
      </div>
      <div id={`${id}-views`} hidden={!shown}>
        {shown ? <ViewList siteId={siteId} bookingId={bookingId} person={person} /> : null}
      </div>
    </div>
  );
}

function ViewList({ siteId, bookingId, person }: { siteId: string; bookingId: string; person: KycPerson }) {
  const t = useTranslations("kyc");
  const trpc = useTRPC();
  const views = useInfiniteQuery(
    trpc.kyc.viewLog.infiniteQueryOptions(
      { siteId, bookingId, person, limit: 10 },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );
  if (views.isPending) {
    return (
      <>
        <p role="status" className="sr-only">
          {t("viewedBy.loading")}
        </p>
        <Skeleton className="h-16 rounded-lg" />
      </>
    );
  }
  if (views.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription>{t("viewedBy.failed")}</AlertDescription>
      </Alert>
    );
  }
  const rows = views.data.pages.flatMap((page) => page.views);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("viewedBy.empty")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col divide-y rounded-lg border">
        {rows.map((view, index) => (
          <li key={`${view.at.toISOString()}-${index}`} className="flex flex-col gap-0.5 px-3 py-2 text-sm">
            <span className="flex flex-wrap items-center gap-2 font-semibold text-heading">
              {view.viewer.name ?? t("viewedBy.unknownUser")}
              {view.viewer.superAdmin ? <Badge variant="outline">{t("viewedBy.platformAdmin")}</Badge> : null}
            </span>
            <span className="flex flex-wrap gap-x-3 text-muted-foreground">
              <span>{t(SLOT_KEYS[view.documentType])}</span>
              <DateTimeText value={view.at} />
            </span>
          </li>
        ))}
      </ol>
      {views.hasNextPage ? (
        <div>
          <Button
            variant="outline"
            size="sm"
            loading={views.isFetchingNextPage}
            onClick={() => void views.fetchNextPage()}
          >
            {t("viewedBy.loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
