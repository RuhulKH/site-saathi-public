"use client";

import type { InstallmentStatus as StoredStatus } from "@site-saathi/api/modules/payments/rules";
import { Badge } from "@site-saathi/ui/components/badge";
import { cn } from "@site-saathi/ui/lib/utils";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  HourglassIcon,
  LockIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";

/** What a row's status reads as on screen: the stored status, plus derived Overdue, Awaiting, and Closed. */
export type ShownStatus =
  "due" | "partially_paid" | "paid" | "overdue" | "awaiting" | "closed" | "superseded" | "waived";

const LOOK: Record<
  ShownStatus,
  { icon: LucideIcon; variant: "outline" | "warning" | "success" | "destructive" | "secondary" }
> = {
  due: { icon: CircleIcon, variant: "outline" },
  partially_paid: { icon: CircleDotIcon, variant: "outline" },
  paid: { icon: CircleCheckIcon, variant: "success" },
  overdue: { icon: TriangleAlertIcon, variant: "destructive" },
  awaiting: { icon: HourglassIcon, variant: "secondary" },
  closed: { icon: LockIcon, variant: "secondary" },
  superseded: { icon: CircleSlashIcon, variant: "secondary" },
  waived: { icon: CircleDashedIcon, variant: "secondary" },
};

/**
 * How a row shows (spec 0011, AC-11, AC-15): replaced and closed rows first, then paid, then overdue (derived
 * from today, never stored), then a pending stage, then due or part paid.
 */
export function shownStatusOf(row: {
  status: StoredStatus;
  overdue: boolean;
  dueDate: string | null;
  originalAmountPaise: bigint | null;
}): ShownStatus {
  if (row.status === "superseded" || row.status === "waived") return row.status;
  if (row.originalAmountPaise !== null) return "closed";
  if (row.status === "paid") return "paid";
  if (row.overdue) return "overdue";
  if (row.dueDate === null) return "awaiting";
  return row.status;
}

/** A row's status in words with an icon, never by color alone (AC-19). */
export function InstallmentStatus({ status, className }: { status: ShownStatus; className?: string }) {
  const t = useTranslations("schedule.status");
  const { icon: Icon, variant } = LOOK[status];
  return (
    <Badge variant={variant} className={cn("gap-1.5 whitespace-nowrap", className)}>
      <Icon aria-hidden="true" className="size-3.5" />
      {t(status)}
    </Badge>
  );
}
