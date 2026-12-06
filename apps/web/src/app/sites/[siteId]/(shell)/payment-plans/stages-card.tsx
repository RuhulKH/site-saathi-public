"use client";

import { REASON_MAX, STAGE_NAME_MAX } from "@site-saathi/api/modules/payments/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDate } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { DateInput } from "@site-saathi/ui/components/date-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@site-saathi/ui/components/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArchiveIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  EllipsisVerticalIcon,
  HourglassIcon,
  MilestoneIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

type Overview = inferRouterOutputs<AppRouter>["paymentPlans"]["overview"];
type StageView = Overview["stages"][number];

type DialogKind = "mark" | "correct" | "undo" | "rename" | "archive";

/** Refetches every view of plans and stages after a change: the page, its archived view, and the counter. */
function useRefreshPlans(siteId: string) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.overview.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.paymentPlans.forCounter.queryKey({ siteId }) }),
    ]);
}

/**
 * The site's development stages (spec 0011, AC-2): in order, each pending or reached on a date, in words with an
 * icon. Builder admins add them, mark them reached, correct or undo a date with a reason, rename, reorder, and
 * archive those nothing uses; everyone else reads them.
 */
export function StagesCard({
  siteId,
  stages,
  today,
  canEdit,
}: {
  siteId: string;
  stages: readonly StageView[];
  today: string;
  canEdit: boolean;
}) {
  const t = useTranslations("plans.stages");
  const trpc = useTRPC();
  const refresh = useRefreshPlans(siteId);
  const id = useId();
  // The last action stays mounted while its dialog closes.
  const [action, setAction] = useState<{ kind: DialogKind; stage: StageView } | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const move = useMutation(trpc.milestones.update.mutationOptions());
  const triggerId = (stage: StageView) => `${id}-${stage.id}-more`;

  const moveStage = (stage: StageView, direction: "up" | "down") =>
    move.mutate(
      { siteId, milestoneId: stage.id, move: direction },
      {
        onSuccess: async () => {
          await refresh();
          toast.success(t(direction === "up" ? "movedUp" : "movedDown", { name: stage.name }));
          // The list reorders under the menu button; put focus back on the moved stage's.
          requestAnimationFrame(() => document.getElementById(triggerId(stage))?.focus());
        },
        onError: (error) => {
          toast.error(t(isSiteClosed(error) ? "siteClosed" : "failed"));
          void refresh();
        },
      },
    );

  const openDialog = (kind: DialogKind, stage: StageView) => {
    setAction({ kind, stage });
    setDialogOpen(true);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t("title")}</h2>
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {canEdit ? <AddStage siteId={siteId} /> : null}
        {stages.length === 0 ? (
          <Empty className="border-0 p-0 md:p-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MilestoneIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("noneTitle")}</EmptyTitle>
              <EmptyDescription>{canEdit ? t("noneDescription") : t("noneReadOnly")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol className="flex flex-col divide-y divide-border rounded-xl border border-border">
            {stages.map((stage, index) => {
              const nameId = `${id}-${stage.id}-name`;
              return (
                // The card is narrow beside the plans, so the actions always get their own row.
                <li key={stage.id} className="flex flex-col gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <p id={nameId} className="font-semibold break-words text-heading">
                      {stage.name}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {stage.reachedOn ? (
                        <Badge variant="success">
                          <CircleCheckIcon data-icon="inline-start" aria-hidden="true" />
                          {t("reachedOn", { date: formatDate(stage.reachedOn) })}
                        </Badge>
                      ) : (
                        <Badge variant="outline">
                          <HourglassIcon data-icon="inline-start" aria-hidden="true" />
                          {t("pending")}
                        </Badge>
                      )}
                      {stage.inUse ? <span className="text-sm text-muted-foreground">{t("inUse")}</span> : null}
                    </div>
                  </div>
                  {canEdit ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {stage.reachedOn ? (
                        <>
                          <Button
                            variant="outline"
                            aria-describedby={nameId}
                            onClick={() => openDialog("correct", stage)}
                          >
                            {t("correct")}
                          </Button>
                          <Button variant="ghost" aria-describedby={nameId} onClick={() => openDialog("undo", stage)}>
                            {t("undo")}
                          </Button>
                        </>
                      ) : (
                        <Button variant="outline" aria-describedby={nameId} onClick={() => openDialog("mark", stage)}>
                          {t("markReached")}
                        </Button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              id={triggerId(stage)}
                              variant="ghost"
                              size="icon"
                              aria-label={t("more", { name: stage.name })}
                            />
                          }
                        >
                          <EllipsisVerticalIcon aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                          <DropdownMenuItem onClick={() => openDialog("rename", stage)}>
                            <PencilIcon aria-hidden="true" />
                            {t("rename")}
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={index === 0} onClick={() => moveStage(stage, "up")}>
                            <ArrowUpIcon aria-hidden="true" />
                            {t("moveUp")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={index === stages.length - 1}
                            onClick={() => moveStage(stage, "down")}
                          >
                            <ArrowDownIcon aria-hidden="true" />
                            {t("moveDown")}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onClick={() => openDialog("archive", stage)}>
                            <ArchiveIcon aria-hidden="true" />
                            {t("archive")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent closeLabel={t("close")}>
          {action ? (
            // A new stage or action starts a new form.
            <StageForm
              key={`${action.kind}-${action.stage.id}`}
              siteId={siteId}
              kind={action.kind}
              stage={action.stage}
              today={today}
              onDone={() => setDialogOpen(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** Adds a stage after the others (AC-2). */
function AddStage({ siteId }: { siteId: string }) {
  const t = useTranslations("plans.stages");
  const trpc = useTRPC();
  const refresh = useRefreshPlans(siteId);
  const id = useId();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation(trpc.milestones.create.mutationOptions());

  const submit = () => {
    const trimmed = name.trim();
    if (trimmed === "") {
      setProblem(t("nameRequired"));
      return;
    }
    create.mutate(
      { siteId, name: trimmed },
      {
        onSuccess: (result) => {
          if (result.outcome === "name_taken") {
            setProblem(t("nameTaken"));
            return;
          }
          toast.success(t("added", { name: result.stage.name }));
          setName("");
          void refresh();
        },
        onError: (error) =>
          isSiteClosed(error)
            ? toast.error(t("siteClosed"))
            : toast.error(t("failed"), { action: { label: t("retry"), onClick: submit } }),
      },
    );
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor={`${id}-name`}>{t("name")}</FieldLabel>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={STAGE_NAME_MAX}
            autoComplete="off"
            onChange={(event) => {
              setName(event.currentTarget.value);
              setProblem(null);
            }}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-hint ${id}-error` : `${id}-hint`}
          />
          <Button type="submit" variant="outline" loading={create.isPending} className="shrink-0">
            {create.isPending ? (
              t("adding")
            ) : (
              <>
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                {t("add")}
              </>
            )}
          </Button>
        </div>
        <FieldDescription id={`${id}-hint`}>{t("nameHint")}</FieldDescription>
        {problem ? <FieldError id={`${id}-error`}>{problem}</FieldError> : null}
      </Field>
    </form>
  );
}

/**
 * One stage action in a dialog (AC-2): mark reached (a date no later than today), correct the date or undo (each
 * with a reason), rename, or archive. Refusals show inside the dialog; success closes it with a toast that says
 * how many payments got or lost a due date.
 */
function StageForm({
  siteId,
  kind,
  stage,
  today,
  onDone,
}: {
  siteId: string;
  kind: DialogKind;
  stage: StageView;
  today: string;
  onDone: () => void;
}) {
  const t = useTranslations("plans.stages");
  const trpc = useTRPC();
  const refresh = useRefreshPlans(siteId);
  const id = useId();
  const [date, setDate] = useState<string | null>(kind === "correct" ? stage.reachedOn : today);
  const [reason, setReason] = useState("");
  const [name, setName] = useState(stage.name);
  const [problems, setProblems] = useState<{ date?: string; reason?: string; name?: string; form?: string }>({});
  const mark = useMutation(trpc.milestones.markReached.mutationOptions());
  const undo = useMutation(trpc.milestones.undo.mutationOptions());
  const rename = useMutation(trpc.milestones.update.mutationOptions());
  const archive = useMutation(trpc.milestones.archive.mutationOptions());
  const pending = mark.isPending || undo.isPending || rename.isPending || archive.isPending;
  const needsReason = kind === "correct" || kind === "undo";

  const finish = (message: string) => {
    toast.success(message);
    void refresh();
    onDone();
  };
  // A stage archived by someone else meanwhile answers NOT_FOUND: the list refetches without it. A Closed site
  // (spec 0012) refuses a rename or an archive.
  const failed = (error: unknown) => {
    toast.error(t(isSiteClosed(error) ? "siteClosed" : "failed"));
    void refresh();
    onDone();
  };

  const submit = () => {
    const trimmed = reason.trim();
    const next = {
      date: (kind === "mark" || kind === "correct") && date === null ? t("markDialog.dateRequired") : undefined,
      reason:
        needsReason && trimmed === ""
          ? t(kind === "undo" ? "undoDialog.reasonRequired" : "markDialog.reasonRequired")
          : undefined,
      name: kind === "rename" && name.trim() === "" ? t("nameRequired") : undefined,
    };
    setProblems(next);
    if (next.date || next.reason || next.name) return;

    switch (kind) {
      case "mark":
      case "correct":
        if (date === null) return;
        mark.mutate(
          { siteId, milestoneId: stage.id, reachedOn: date, ...(kind === "correct" ? { reason: trimmed } : {}) },
          {
            onSuccess: (result) => {
              if (result.outcome === "reached") {
                finish(
                  t(kind === "correct" ? "markDialog.corrected" : "markDialog.done", {
                    name: stage.name,
                    rows: result.rowsDated,
                  }),
                );
              } else if (result.outcome === "bad_date") {
                setProblems({ date: t("markDialog.badDate") });
              } else {
                // Someone else marked it meanwhile: a change now needs a reason.
                setProblems({ reason: t("markDialog.reasonRequired") });
                void refresh();
              }
            },
            onError: failed,
          },
        );
        return;
      case "undo":
        undo.mutate(
          { siteId, milestoneId: stage.id, reason: trimmed },
          {
            onSuccess: (result) => {
              if (result.outcome === "undone")
                finish(t("undoDialog.done", { name: stage.name, rows: result.rowsCleared }));
              else if (result.outcome === "not_reached") finish(t("undoDialog.notReached", { name: stage.name }));
              else setProblems({ reason: t("undoDialog.reasonRequired") });
            },
            onError: failed,
          },
        );
        return;
      case "rename":
        rename.mutate(
          { siteId, milestoneId: stage.id, name: name.trim() },
          {
            onSuccess: (result) => {
              if (result.outcome === "name_taken") setProblems({ name: t("nameTaken") });
              else finish(t("renamed", { name: result.stage.name }));
            },
            onError: failed,
          },
        );
        return;
      case "archive":
        archive.mutate(
          { siteId, milestoneId: stage.id },
          {
            onSuccess: (result) => {
              if (result.outcome === "stage_in_use") {
                setProblems({ form: t("archiveDialog.inUse", { name: stage.name }) });
                void refresh();
              } else finish(t("archiveDialog.done", { name: stage.name }));
            },
            onError: failed,
          },
        );
    }
  };

  const title = {
    mark: t("markDialog.title", { name: stage.name }),
    correct: t("markDialog.correctTitle", { name: stage.name }),
    undo: t("undoDialog.title", { name: stage.name }),
    rename: t("renameDialog.title", { name: stage.name }),
    archive: t("archiveDialog.title", { name: stage.name }),
  }[kind];
  const description = {
    mark: t("markDialog.description"),
    correct: t("markDialog.description"),
    undo: t("undoDialog.description", { name: stage.name }),
    rename: null,
    archive: t("archiveDialog.description"),
  }[kind];
  const confirm = {
    mark: t("markDialog.confirm"),
    correct: t("markDialog.confirmCorrect"),
    undo: t("undoDialog.confirm"),
    rename: t("renameDialog.confirm"),
    archive: t("archiveDialog.confirm"),
  }[kind];

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
      </DialogHeader>

      <FieldGroup>
        {kind === "mark" || kind === "correct" ? (
          <Field data-invalid={problems.date ? true : undefined}>
            <FieldLabel id={`${id}-date-label`} htmlFor={`${id}-date`} required>
              {t("markDialog.date")}
            </FieldLabel>
            <DateInput
              id={`${id}-date`}
              labelId={`${id}-date-label`}
              required
              value={date}
              onValueChange={setDate}
              placeholder={t("markDialog.datePlaceholder")}
              formatValue={formatDate}
              max={today}
              aria-invalid={problems.date ? true : undefined}
              aria-describedby={problems.date ? `${id}-date-hint ${id}-date-error` : `${id}-date-hint`}
            />
            <FieldDescription id={`${id}-date-hint`}>{t("markDialog.dateHint")}</FieldDescription>
            {problems.date ? <FieldError id={`${id}-date-error`}>{problems.date}</FieldError> : null}
          </Field>
        ) : null}

        {needsReason ? (
          <Field data-invalid={problems.reason ? true : undefined}>
            <FieldLabel htmlFor={`${id}-reason`} required>
              {kind === "undo" ? t("undoDialog.reason") : t("markDialog.reason")}
            </FieldLabel>
            <Textarea
              id={`${id}-reason`}
              value={reason}
              maxLength={REASON_MAX}
              required
              className="min-h-16"
              onChange={(event) => setReason(event.target.value)}
              aria-invalid={problems.reason ? true : undefined}
              aria-describedby={problems.reason ? `${id}-reason-hint ${id}-reason-error` : `${id}-reason-hint`}
            />
            <FieldDescription id={`${id}-reason-hint`}>
              {kind === "undo" ? t("undoDialog.reasonHint") : t("markDialog.reasonHint")}
            </FieldDescription>
            {problems.reason ? <FieldError id={`${id}-reason-error`}>{problems.reason}</FieldError> : null}
          </Field>
        ) : null}

        {kind === "rename" ? (
          <Field data-invalid={problems.name ? true : undefined}>
            <FieldLabel htmlFor={`${id}-name`} required>
              {t("renameDialog.name")}
            </FieldLabel>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={STAGE_NAME_MAX}
              autoComplete="off"
              required
              onChange={(event) => setName(event.currentTarget.value)}
              aria-invalid={problems.name ? true : undefined}
              aria-describedby={problems.name ? `${id}-name-error` : undefined}
            />
            {problems.name ? <FieldError id={`${id}-name-error`}>{problems.name}</FieldError> : null}
          </Field>
        ) : null}
      </FieldGroup>

      {problems.form ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{problems.form}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("cancel")}
        </Button>
        <Button type="submit" variant={kind === "archive" ? "destructive" : "default"} loading={pending}>
          {pending ? t("saving") : confirm}
        </Button>
      </DialogFooter>
    </form>
  );
}
