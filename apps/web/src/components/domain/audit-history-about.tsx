import { Card, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { EyeIcon, LockKeyholeIcon, UserRoundIcon, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

function Point({ icon: Icon, title, description }: { icon: LucideIcon; title: string; description: string }) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground"
      >
        <Icon className="size-5" />
      </span>
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold text-heading">{title}</h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
    </li>
  );
}

/** Beside the timeline: what an entry holds, that nobody can change it, and that viewing is recorded. */
export function AuditHistoryAbout() {
  const t = useTranslations("audit.about");
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-5">
          <Point icon={UserRoundIcon} title={t("whoTitle")} description={t("whoDescription")} />
          <Point icon={LockKeyholeIcon} title={t("permanentTitle")} description={t("permanentDescription")} />
          <Point icon={EyeIcon} title={t("viewsTitle")} description={t("viewsDescription")} />
        </ul>
      </CardContent>
    </Card>
  );
}
