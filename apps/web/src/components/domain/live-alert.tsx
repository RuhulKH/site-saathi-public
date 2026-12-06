import { Alert, AlertAction, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { cn } from "@site-saathi/ui/lib/utils";
import { BanIcon, HandIcon, XIcon, ZapIcon, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

/** Why a claim failed (spec 0005, AC-2, AC-3): lost the race, not for sale, or already holding one. */
export type LiveAlertReason = "just_taken" | "not_available" | "hold_limit";

type LiveAlertProps = {
  /** The plot the claim asked for; for `hold_limit`, the plot the buyer already holds. */
  plotNumber: string;
  reason?: LiveAlertReason;
  /** Who took it, only when #22 adds it to the response. Never for a customer (AC-15). */
  takenBy?: string;
  /**
   * `true` only for the user's own failed claim: it becomes an assertive `alert`. Plot changes
   * from the events stream are not announced one by one.
   */
  announce?: boolean;
  onDismiss?: () => void;
  className?: string;
};

const ICONS: Record<LiveAlertReason, LucideIcon> = {
  just_taken: ZapIcon,
  not_available: BanIcon,
  hold_limit: HandIcon,
};

/** The amber banner for a failed claim: an icon and words, never color alone. */
export function LiveAlert({
  plotNumber,
  reason = "just_taken",
  takenBy,
  announce = false,
  onDismiss,
  className,
}: LiveAlertProps) {
  const t = useTranslations("booking");
  const Icon = ICONS[reason];
  const title =
    reason === "hold_limit"
      ? t("holdLimit", { number: plotNumber })
      : reason === "not_available"
        ? t("notAvailable", { number: plotNumber })
        : takenBy
          ? t("justTakenBy", { number: plotNumber, name: takenBy })
          : t("justTaken", { number: plotNumber });
  const detail =
    reason === "hold_limit"
      ? t("holdLimitDetail")
      : reason === "not_available"
        ? t("notAvailableDetail")
        : t("justTakenDetail");

  return (
    <Alert variant="warning" role={announce ? "alert" : "note"} className={cn("shadow-card", className)}>
      <Icon aria-hidden="true" className={cn("text-warning-text", reason === "just_taken" && "fill-warning")} />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{detail}</AlertDescription>
      {onDismiss ? (
        <AlertAction>
          <Button variant="ghost" size="icon" aria-label={t("dismissAlert")} onClick={onDismiss}>
            <XIcon aria-hidden="true" />
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}
