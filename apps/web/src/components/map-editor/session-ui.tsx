"use client";

import type { DetectionReport } from "@site-saathi/api/modules/plans/detection";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { cn } from "@site-saathi/ui/lib/utils";
import { CircleAlertIcon, CloudOffIcon, EyeIcon, LockOpenIcon, ScanSearchIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useState } from "react";

import type { DraftBackup } from "./autosave";
import { useEditor } from "./store";
import type { SessionBanner } from "./use-draft-session";

/**
 * Under the top bar while this tab cannot edit (AC-16): who holds the lock and since when, with Take
 * over (confirmed first); or that nobody does, with Start editing; or why editing ended here.
 */
export function SessionBar({
  banner,
  takingOver,
  onTakeOver,
}: {
  banner: SessionBanner | null;
  takingOver: boolean;
  onTakeOver: () => void;
}) {
  const t = useTranslations("mapEditor");
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });
  if (!banner) return null;

  const ended = banner.kind === "ended";
  const text =
    banner.kind === "held"
      ? t(banner.name ? "status.lockedBy" : "status.lockedByUnknown", {
          name: banner.name,
          time: format.relativeTime(banner.seenAt, now),
        })
      : banner.kind === "free"
        ? t("status.nobodyEditing")
        : banner.text;
  const Icon = ended ? CircleAlertIcon : banner.kind === "free" ? LockOpenIcon : EyeIcon;

  return (
    <Alert
      variant={ended ? "destructive" : "warning"}
      role={ended ? "alert" : "status"}
      className="rounded-none border-x-0 border-t-0"
    >
      <Icon aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>{text}</span>
        {!ended || banner.canTakeOver ? (
          <Button size="sm" variant="outline" loading={takingOver} onClick={onTakeOver}>
            {banner.kind === "free" ? t("status.startEditing") : t("status.takeOver")}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

const noticeKey = (layoutMapId: string) => `site-saathi:detection-notice:${layoutMapId}`;

function noticeDismissed(layoutMapId: string): boolean {
  try {
    return sessionStorage.getItem(noticeKey(layoutMapId)) !== null;
  } catch {
    return false;
  }
}

/**
 * Spec 0008, AC-9: detection never blocks onboarding. When it failed or found nothing, the editor says so once
 * per version (dismissing is remembered for this browser tab) and offers both ways on: draw the plots here, or
 * go back to the map page to discard the draft and upload again.
 */
export function DetectionNotice({
  layoutMapId,
  report,
  mapHref,
}: {
  layoutMapId: string;
  report: DetectionReport | null;
  mapHref: Route;
}) {
  const t = useTranslations("mapEditor.detection");
  const [dismissed, setDismissed] = useState(() => noticeDismissed(layoutMapId));
  if (dismissed || !report || report.outcome === "found") return null;

  const dismiss = () => {
    try {
      sessionStorage.setItem(noticeKey(layoutMapId), "dismissed");
    } catch {
      // Blocked storage only means the notice shows again on the next visit.
    }
    setDismissed(true);
  };

  return (
    <Alert variant="warning" role="status" className="rounded-none border-x-0 border-t-0">
      <ScanSearchIcon aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>{t("notice")}</span>
        <span className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={dismiss}>
            {t("draw")}
          </Button>
          {/* Merged so the outline's border wins over the base transparent one; the alert underlines links, this one looks like the button beside it. */}
          <Link href={mapHref} className={cn(buttonVariants({ size: "sm", variant: "outline" }), "no-underline!")}>
            {t("backToMap")}
          </Link>
        </span>
      </AlertDescription>
    </Alert>
  );
}

/** While a failed save waits for its next try (AC-17): the changes are safe in this browser. */
export function SaveRetryBar({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("mapEditor.save");
  const retryAt = useEditor((state) => state.saveRetryAt);
  const now = useNow({ updateInterval: 1000 });
  if (retryAt === null) return null;
  const seconds = Math.max(0, Math.ceil((retryAt - now.getTime()) / 1000));

  return (
    <Alert variant="warning" role="status" className="rounded-none border-x-0 border-t-0">
      <CloudOffIcon aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>{t("notSaved", { seconds })}</span>
        <Button size="sm" variant="outline" onClick={onRetry}>
          {t("retryNow")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** Take over confirms first: the holder's unsaved changes are lost (AC-16). */
export function TakeoverDialog({
  open,
  onOpenChange,
  holderName,
  takingOver,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  holderName: string;
  takingOver: boolean;
  onConfirm: () => void;
}) {
  const t = useTranslations("mapEditor.takeover");
  const tCommon = useTranslations("common");

  return (
    <Dialog open={open} onOpenChange={(next) => !takingOver && onOpenChange(next)}>
      <DialogContent closeLabel={tCommon("close")}>
        <DialogHeader>
          <DialogTitle>{holderName ? t("title", { name: holderName }) : t("titleUnknown")}</DialogTitle>
          <DialogDescription>
            {holderName ? t("description", { name: holderName }) : t("descriptionUnknown")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={takingOver}>
            {t("cancel")}
          </Button>
          <Button onClick={onConfirm} loading={takingOver}>
            {takingOver ? t("taking") : t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A newer unsaved copy this browser kept for the draft, offered back on open (AC-17). */
export function RestoreDialog({
  backup,
  onRestore,
  onDrop,
}: {
  backup: DraftBackup | null;
  onRestore: () => void;
  onDrop: () => void;
}) {
  const t = useTranslations("mapEditor.restore");
  const tCommon = useTranslations("common");

  return (
    <Dialog open={backup !== null} onOpenChange={(open) => !open && onDrop()}>
      <DialogContent closeLabel={tCommon("close")}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {backup ? t("description", { time: formatDateTime(new Date(backup.savedAt)) }) : null}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onDrop}>
            {t("discard")}
          </Button>
          <Button onClick={onRestore}>{t("restore")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
