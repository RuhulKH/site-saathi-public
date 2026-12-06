"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { Switch } from "@site-saathi/ui/components/switch";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  InfoIcon,
  PencilIcon,
  PlusIcon,
  StarIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { usePlanSummary } from "@/components/domain/plan-line";
import { PLAN_TYPE_KEYS } from "@/i18n/schedule-keys";
import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import { PlanEditor } from "./plan-editor";
import { StagesCard } from "./stages-card";

type Overview = inferRouterOutputs<AppRouter>["paymentPlans"]["overview"];
type PlanTemplate = Overview["plans"][number];

/**
 * The Payment plans page (spec 0011, AC-1, AC-2): the site's plans with their one line summaries, the plan editor
 * with its sample schedule, and the development stages. Builder admins change them; accountants read them. The
 * page refetches on focus and after its own changes (no live event).
 */
export function PlansScreen({ siteId, canEdit }: { siteId: string; canEdit: boolean }) {
  const t = useTranslations("plans");
  const trpc = useTRPC();
  const id = useId();
  const [showArchived, setShowArchived] = useState(false);
  const overview = useQuery({
    ...trpc.paymentPlans.overview.queryOptions({ siteId, includeArchived: showArchived }),
    placeholderData: keepPreviousData,
  });
  /** The plan in the editor (null for a new one), and the control focus returns to when it closes. */
  const [editing, setEditing] = useState<{ planId: string | null; returnTo: string } | null>(null);

  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(target)?.focus();
  });

  if (overview.isPending) {
    return (
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" aria-busy="true">
        <span className="sr-only" role="status">
          {t("page.loading")}
        </span>
        <Skeleton className="h-80 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    );
  }
  if (overview.isError) {
    return (
      <Alert variant="destructive" role="alert">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {t("page.failed")}
          <Button variant="outline" size="sm" onClick={() => void overview.refetch()}>
            {t("page.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const { plans, stages, today } = overview.data;
  const editingPlan = editing?.planId ? (plans.find((plan) => plan.id === editing.planId) ?? null) : null;
  const newId = `${id}-new`;
  const editId = (plan: PlanTemplate) => `${id}-${plan.id}-edit`;

  const closeEditor = () => {
    focusNext.current = editing?.returnTo ?? null;
    setEditing(null);
  };

  return (
    <div className="flex flex-col gap-6">
      {canEdit && editing && (editing.planId === null || editingPlan) ? (
        <PlanEditor
          key={editing.planId ?? "new"}
          siteId={siteId}
          plan={editingPlan}
          stages={stages}
          today={today}
          onClose={closeEditor}
        />
      ) : null}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <PlansCard
          siteId={siteId}
          plans={plans}
          canEdit={canEdit}
          editing={editing !== null}
          showArchived={showArchived}
          onShowArchived={setShowArchived}
          newId={newId}
          editId={editId}
          onNew={() => setEditing({ planId: null, returnTo: newId })}
          onEdit={(plan) => setEditing({ planId: plan.id, returnTo: editId(plan) })}
        />
        <StagesCard siteId={siteId} stages={stages} today={today} canEdit={canEdit} />
      </div>
    </div>
  );
}

function PlansCard({
  siteId,
  plans,
  canEdit,
  editing,
  showArchived,
  onShowArchived,
  newId,
  editId,
  onNew,
  onEdit,
}: {
  siteId: string;
  plans: readonly PlanTemplate[];
  canEdit: boolean;
  /** The editor is open: one plan at a time, so nothing typed is lost to another. */
  editing: boolean;
  showArchived: boolean;
  onShowArchived: (shown: boolean) => void;
  newId: string;
  editId: (plan: PlanTemplate) => string;
  onNew: () => void;
  onEdit: (plan: PlanTemplate) => void;
}) {
  const t = useTranslations("plans");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const summaryOf = usePlanSummary();
  const id = useId();
  const setArchived = useMutation(trpc.paymentPlans.setArchived.mutationOptions());
  const live = plans.filter((plan) => !plan.archived);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.overview.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.forCounter.queryKey({ siteId }) }),
    ]);

  const toggleArchived = (plan: PlanTemplate) =>
    setArchived.mutate(
      { siteId, planId: plan.id, archived: !plan.archived },
      {
        onSuccess: async (result) => {
          switch (result.outcome) {
            case "archived":
              toast.success(t("list.archivedToast", { name: plan.name }));
              break;
            case "restored":
              toast.success(t("list.restoredToast", { name: plan.name }));
              break;
            case "name_taken":
              toast.error(t("list.restoreNameTaken", { name: plan.name }));
              break;
            case "invalid":
              toast.error(t("list.restoreInvalid", { name: plan.name }));
          }
          await refresh();
          // An archived plan may leave the list; focus goes back to the list's title.
          requestAnimationFrame(() => {
            if (!document.activeElement || document.activeElement === document.body)
              document.getElementById(`${id}-title`)?.focus();
          });
        },
        onError: (error) =>
          isSiteClosed(error)
            ? toast.error(t("siteClosed"))
            : toast.error(t("list.failed", { name: plan.name }), {
                action: { label: t("list.retry"), onClick: () => toggleArchived(plan) },
              }),
      },
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-title`} tabIndex={-1} className="outline-none">
            {t("list.title")}
          </h2>
        </CardTitle>
        <CardDescription>{t("list.description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex min-h-hit items-center gap-3 text-sm font-semibold text-heading">
            <Switch checked={showArchived} onCheckedChange={onShowArchived} />
            {t("list.showArchived")}
          </label>
          {canEdit ? (
            <Button id={newId} disabled={editing} onClick={onNew}>
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("list.new")}
            </Button>
          ) : null}
        </div>

        {live.length > 0 && !live.some((plan) => plan.isDefault) ? (
          <Alert variant="info">
            <InfoIcon aria-hidden="true" />
            <AlertDescription>{t("list.noDefault")}</AlertDescription>
          </Alert>
        ) : null}
        {live.length === 0 && plans.length > 0 ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>{t("list.noneLive")}</AlertDescription>
          </Alert>
        ) : null}

        {plans.length === 0 ? (
          <Empty className="border-0 p-0 md:p-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarClockIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("list.noneTitle")}</EmptyTitle>
              <EmptyDescription>{canEdit ? t("list.noneDescription") : t("list.noneReadOnly")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
            {plans.map((plan) => (
              <li
                key={plan.id}
                className="flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold break-words text-heading">{plan.name}</h3>
                    {plan.isDefault ? (
                      <Badge variant="info">
                        <StarIcon data-icon="inline-start" aria-hidden="true" />
                        {t("list.default")}
                      </Badge>
                    ) : null}
                    {plan.archived ? (
                      <Badge variant="secondary">
                        <ArchiveIcon data-icon="inline-start" aria-hidden="true" />
                        {t("list.archived")}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {t("list.line", { type: t(PLAN_TYPE_KEYS[plan.type]), summary: summaryOf(plan) })}
                  </p>
                </div>
                {canEdit ? (
                  <div className="flex flex-wrap items-center gap-2 md:shrink-0 md:flex-nowrap">
                    {plan.archived ? null : (
                      <Button
                        id={editId(plan)}
                        variant="outline"
                        disabled={editing}
                        aria-label={t("list.editName", { name: plan.name })}
                        onClick={() => onEdit(plan)}
                      >
                        <PencilIcon data-icon="inline-start" aria-hidden="true" />
                        {t("list.edit")}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      loading={setArchived.isPending && setArchived.variables?.planId === plan.id}
                      aria-label={t(plan.archived ? "list.restoreName" : "list.archiveName", { name: plan.name })}
                      onClick={() => toggleArchived(plan)}
                    >
                      {plan.archived ? (
                        <ArchiveRestoreIcon data-icon="inline-start" aria-hidden="true" />
                      ) : (
                        <ArchiveIcon data-icon="inline-start" aria-hidden="true" />
                      )}
                      {plan.archived ? t("list.restore") : t("list.archive")}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
