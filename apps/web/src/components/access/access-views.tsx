import type { DenialReason } from "@site-saathi/api/access/errors";
import { buttonVariants } from "@site-saathi/ui/components/button";
import { CirclePauseIcon, MapPinOffIcon, ShieldXIcon, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

import type { AccessFailure } from "@/lib/access-errors";

/** One full page status card: an icon, the `h1`, what happened, and what to do next. */
export function AccessStatus({
  icon: Icon,
  title,
  description,
  children,
  footnote,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children?: React.ReactNode;
  footnote?: string;
}) {
  return (
    <section aria-labelledby="access-status-title" className="my-auto flex w-full justify-center py-4">
      <div className="flex w-full max-w-xl flex-col items-center gap-6 rounded-xl border bg-card p-8 text-center shadow-card md:p-12">
        <span
          aria-hidden="true"
          className="flex size-14 items-center justify-center rounded-2xl bg-accent text-accent-foreground"
        >
          <Icon className="size-7" />
        </span>
        <div className="flex flex-col gap-2">
          <h1 id="access-status-title" className="text-2xl font-bold tracking-tight text-balance">
            {title}
          </h1>
          <p className="text-base text-balance text-muted-foreground">{description}</p>
        </div>
        {children}
        {footnote ? <p className="text-sm text-muted-foreground">{footnote}</p> : null}
      </div>
    </section>
  );
}

function GoToSites({ label }: { label: string }) {
  return (
    <Link href="/" className={buttonVariants({ size: "lg" })}>
      {label}
    </Link>
  );
}

const FORBIDDEN_MESSAGE_KEYS = {
  no_role_on_site: "noRoleOnSite",
  no_role_on_tenant: "noRoleOnTenant",
  no_permission: "noPermission",
  not_owner: "notOwner",
  tenant_suspended: "generic",
} as const satisfies Record<DenialReason, string>;

/** FORBIDDEN (AC-16, AC-20): says why with the reason code, and leads back to the user's sites. */
export function ForbiddenView({ reason }: { reason: DenialReason | null }) {
  const t = useTranslations("access.forbidden");
  return (
    <AccessStatus
      icon={ShieldXIcon}
      title={t("title")}
      description={t(reason ? FORBIDDEN_MESSAGE_KEYS[reason] : "generic")}
      footnote={reason ? t("reference", { code: reason }) : undefined}
    >
      <GoToSites label={t("goToSites")} />
    </AccessStatus>
  );
}

/** FORBIDDEN `tenant_suspended` (AC-13). */
export function SuspendedView() {
  const t = useTranslations("access.suspended");
  return (
    <AccessStatus icon={CirclePauseIcon} title={t("title")} description={t("description")}>
      <GoToSites label={t("goToSites")} />
    </AccessStatus>
  );
}

/** NOT_FOUND: an unknown id, a soft deleted site, or a page that does not exist. */
export function NotFoundView() {
  const t = useTranslations("access.notFound");
  return (
    <AccessStatus icon={MapPinOffIcon} title={t("title")} description={t("description")}>
      <GoToSites label={t("goToSites")} />
    </AccessStatus>
  );
}

/** The view for a refused call: not found, suspended, or forbidden. */
export function AccessFailureView({ failure }: { failure: AccessFailure }) {
  if (failure.code === "NOT_FOUND") return <NotFoundView />;
  if (failure.reason === "tenant_suspended") return <SuspendedView />;
  return <ForbiddenView reason={failure.reason} />;
}
