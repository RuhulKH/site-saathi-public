import { formatArea } from "@site-saathi/i18n/format";
import { cn } from "@site-saathi/ui/lib/utils";
import { useTranslations } from "next-intl";

/** A plot's area in square feet: `1,200 sq ft`, with the unit from messages. */
export function AreaText({ sqFt, className }: { sqFt: number; className?: string }) {
  const t = useTranslations("common");
  return <span className={cn("whitespace-nowrap tabular-nums", className)}>{formatArea(sqFt, t("units.sqFt"))}</span>;
}
