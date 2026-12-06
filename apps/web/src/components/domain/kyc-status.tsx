"use client";

import type { KycStatus } from "@site-saathi/api/modules/kyc/rules";
import { cn } from "@site-saathi/ui/lib/utils";
import { BadgeCheckIcon, CircleAlertIcon, CircleCheckIcon, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { KYC_STATUS_KEYS } from "@/i18n/kyc-keys";

const STATUS_ICONS: Record<KycStatus, LucideIcon> = {
  incomplete: CircleAlertIcon,
  complete: CircleCheckIcon,
  verified: BadgeCheckIcon,
};

const STATUS_TONES: Record<KycStatus, string> = {
  incomplete: "text-warning-text",
  complete: "text-heading",
  verified: "text-success-text",
};

/** A KYC status as words with an icon (spec 0017, AC-10): never color alone. */
export function KycStatusText({ status, className }: { status: KycStatus; className?: string }) {
  const t = useTranslations("kyc");
  const Icon = STATUS_ICONS[status];
  return (
    <span
      data-kyc-status={status}
      className={cn("inline-flex items-center gap-1.5 font-semibold", STATUS_TONES[status], className)}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {t(KYC_STATUS_KEYS[status])}
    </span>
  );
}
