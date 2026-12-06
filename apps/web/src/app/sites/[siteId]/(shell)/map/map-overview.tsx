"use client";

import { PREP_STALE_MS } from "@site-saathi/api/modules/maps/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { Spinner } from "@site-saathi/ui/components/spinner";
import { Switch } from "@site-saathi/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, CopyIcon, FileUpIcon, LockIcon, MapIcon, PencilRulerIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";

import { clearLockToken, readLockToken, writeLockToken } from "@/components/map-editor/lock-token";
import { siteHref } from "@/components/shell/nav-config";
import { isSiteClosed, mapErrorOf } from "@/lib/map-errors";
import { prepErrorKey } from "@/i18n/map-keys";
import { useSiteEvents } from "@/lib/site-events";
import { uploadFile, UploadError } from "@/lib/upload";
import { useTRPC } from "@/utils/trpc";

type Overview = inferRouterOutputs<AppRouter>["maps"]["overview"];
type Draft = NonNullable<Overview["draft"]>;

const PLAN_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
const PLAN_MAX_BYTES = 50 * 1024 * 1024;

const editorHref = (siteId: string) => siteHref(siteId, "map/edit");

/**
 * The map page (spec 0007, AC-19): the published version on the left, the draft on the right, kept
 * live by `map.draft_changed` and `map.published`. When the plan the lock holder uploaded is ready,
 * their page moves on to the editor without a reload; other admins' pages update in place (AC-2).
 */
export function MapOverview({ siteId, siteName }: { siteId: string; siteName: string }) {
  const t = useTranslations("map");
  const tCommon = useTranslations("common");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const overview = useQuery(trpc.maps.overview.queryOptions({ siteId }));
  const [discardOpen, setDiscardOpen] = useState(false);

  const refetch = () => queryClient.invalidateQueries({ queryKey: trpc.maps.overview.queryKey({ siteId }) });
  useSiteEvents(siteId, {
    onEvent: async (event) => {
      if (event.type !== "map.draft_changed" && event.type !== "map.published") return;
      await refetch();
      const draft = queryClient.getQueryData(trpc.maps.overview.queryKey({ siteId }))?.draft;
      if (
        event.type === "map.draft_changed" &&
        event.change === "prepared" &&
        draft?.layoutMapId === event.layoutMapId &&
        draft.lock?.mine
      ) {
        router.push(editorHref(siteId));
      }
    },
    onSync: () => void refetch(),
  });

  const draft = overview.data?.draft ?? null;
  const published = overview.data?.published ?? null;

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description", { site: siteName })}
        actions={
          draft?.prepStatus === "ready" ? (
            <Link href={editorHref(siteId)} className={buttonVariants({ className: "hidden lg:inline-flex" })}>
              <PencilRulerIcon aria-hidden="true" />
              {t("actions.continue")}
            </Link>
          ) : null
        }
      />

      {overview.isPending ? (
        <div className="grid gap-6 md:grid-cols-2" aria-busy="true">
          <span className="sr-only" role="status">
            {t("loading")}
          </span>
          <Skeleton className="h-64 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : overview.isError ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {tCommon("loadFailed")}
            <Button variant="outline" size="sm" onClick={() => void overview.refetch()}>
              {tCommon("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="grid items-start gap-6 md:grid-cols-2">
          <PublishedCard published={published} />
          <DraftCard
            siteId={siteId}
            draft={draft}
            hasPublished={published !== null}
            onDiscard={() => setDiscardOpen(true)}
          />
          <PlanVisibilityCard siteId={siteId} showPlan={overview.data.showPlan} />
        </div>
      )}

      {draft ? <DiscardDialog siteId={siteId} draft={draft} open={discardOpen} onOpenChange={setDiscardOpen} /> : null}
    </>
  );
}

/**
 * Whether customers and brokers see the plan drawing behind the map (spec 0009, AC-15); the team always
 * does. Each change is an audit row, and open customer and broker maps follow within a second.
 */
function PlanVisibilityCard({ siteId, showPlan }: { siteId: string; showPlan: boolean }) {
  const t = useTranslations("map");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const change = useMutation(
    trpc.sites.setShowPlan.mutationOptions({
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.maps.overview.queryKey({ siteId }) }),
      onError: (error) => toast.error(t(isSiteClosed(error) ? "showPlan.closed" : "showPlan.failed")),
    }),
  );
  // Shows the new state at once while it saves.
  const checked = change.isPending ? (change.variables?.showPlan ?? showPlan) : showPlan;

  return (
    <Card className="md:col-span-2">
      <CardHeader>
        <CardTitle className="text-lg font-semibold text-heading">{t("showPlan.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <label className="flex min-h-hit items-center gap-3 text-base font-medium text-heading">
          <Switch
            checked={checked}
            disabled={change.isPending}
            onCheckedChange={(next) => change.mutate({ siteId, showPlan: next })}
            aria-describedby={`${id}-help`}
          />
          {t("showPlan.label")}
          {change.isPending ? <Spinner aria-hidden="true" /> : null}
        </label>
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {t("showPlan.help")}
        </p>
      </CardContent>
    </Card>
  );
}

function PublishedCard({ published }: { published: Overview["published"] }) {
  const t = useTranslations("map");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg font-semibold text-heading">{t("published.title")}</CardTitle>
        {published ? (
          <CardDescription>
            {t("published.publishedBy", {
              date: formatDateTime(published.publishedAt),
              name: published.publishedByName,
            })}
          </CardDescription>
        ) : null}
      </CardHeader>
      <CardContent>
        {published ? (
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant="secondary">{t("published.version", { version: published.version })}</Badge>
            <p className="text-base text-heading tabular-nums">
              {t("published.plots", { count: published.plotCount })}
            </p>
          </div>
        ) : (
          <Empty className="border-0 p-0 md:p-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MapIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{t("published.noneTitle")}</EmptyTitle>
              <EmptyDescription>{t("published.noneDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

function DraftCard({
  siteId,
  draft,
  hasPublished,
  onDiscard,
}: {
  siteId: string;
  draft: Draft | null;
  hasPublished: boolean;
  onDiscard: () => void;
}) {
  const t = useTranslations("map");
  const format = useFormatter();
  const now = useNow({ updateInterval: 30_000 });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg font-semibold text-heading">{t("draft.title")}</CardTitle>
        {draft ? <CardDescription>{t("draft.version", { version: draft.version })}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {draft === null ? (
          <>
            <p className="text-base text-muted-foreground">
              {hasPublished ? t("draft.noneDescriptionPublished") : t("draft.noneDescription")}
            </p>
            {hasPublished ? <EditCurrent siteId={siteId} /> : null}
            <PlanUpload siteId={siteId} label={hasPublished ? t("actions.uploadNew") : t("actions.upload")} />
          </>
        ) : draft.prepStatus === "pending" || draft.prepStatus === "detecting" ? (
          // Spec 0008, AC-1: once the background is saved, every open map page shows Finding plots.
          <div className="flex items-start gap-3" role="status">
            <Spinner className="mt-0.5 size-5 text-primary" />
            <div className="flex flex-col gap-1">
              <p className="font-semibold text-heading">
                {draft.prepStatus === "detecting" ? t("draft.detectingTitle") : t("draft.preparingTitle")}
              </p>
              <p className="text-sm text-muted-foreground">
                {draft.pendingSince && now.getTime() - new Date(draft.pendingSince).getTime() > PREP_STALE_MS
                  ? t(draft.prepStatus === "detecting" ? "draft.detectingStale" : "draft.preparingStale")
                  : t(draft.prepStatus === "detecting" ? "draft.detectingDescription" : "draft.preparingDescription")}
              </p>
            </div>
          </div>
        ) : draft.prepStatus === "failed" ? (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertTitle>{t("draft.failedTitle")}</AlertTitle>
            <AlertDescription>
              {t(prepErrorKey(draft.prepError))} {t("draft.failedDescription")}
            </AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="font-semibold text-heading">{t("draft.readyTitle")}</p>
            <p className="text-sm text-muted-foreground">{t("draft.readyDescription")}</p>
            {draft.sourcePages && draft.sourcePages > 1 ? (
              <p className="text-sm text-muted-foreground">{t("draft.pages", { count: draft.sourcePages })}</p>
            ) : null}
            <p className="flex items-center gap-2 text-sm text-heading">
              <LockIcon aria-hidden="true" className="size-4 text-muted-foreground" />
              {draft.lock === null
                ? t("draft.free")
                : draft.lock.mine
                  ? t("draft.lockedByYou")
                  : t(draft.lock.holderName ? "draft.lockedBy" : "draft.lockedByUnknown", {
                      name: draft.lock.holderName,
                      time: format.relativeTime(new Date(draft.lock.seenAt), now),
                    })}
            </p>
          </div>
        )}
        {draft?.prepStatus === "ready" ? (
          <p className="text-sm text-muted-foreground lg:hidden">{t("computerOnly")}</p>
        ) : null}
      </CardContent>
      {draft ? (
        <CardFooter className="flex flex-wrap gap-3 border-t pt-(--card-spacing) pb-(--card-spacing)">
          {draft.prepStatus === "ready" ? (
            <Link href={editorHref(siteId)} className={buttonVariants({ className: "hidden lg:inline-flex" })}>
              <PencilRulerIcon aria-hidden="true" />
              {t("actions.continue")}
            </Link>
          ) : null}
          <Button variant="outline" onClick={onDiscard}>
            <Trash2Icon aria-hidden="true" />
            {t("actions.discard")}
          </Button>
        </CardFooter>
      ) : null}
    </Card>
  );
}

/**
 * Edit map from the published version (AC-14): a draft with the same plan and plots, ready at once, so
 * the editor opens straight away.
 */
function EditCurrent({ siteId }: { siteId: string }) {
  const t = useTranslations("map");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [failure, setFailure] = useState<string | null>(null);
  const start = useMutation(trpc.maps.startDraft.mutationOptions());

  const copy = async () => {
    setFailure(null);
    try {
      await start.mutateAsync({ siteId, from: { kind: "published" } });
      await queryClient.invalidateQueries({ queryKey: trpc.maps.overview.queryKey({ siteId }) });
      router.push(editorHref(siteId));
    } catch (error) {
      const reason = mapErrorOf(error)?.reason;
      setFailure(
        t(
          reason === "draft_exists"
            ? "upload.errors.draftExists"
            : reason === "no_published_map"
              ? "editCurrent.noPublished"
              : reason === "site_closed"
                ? "upload.errors.siteClosed"
                : "editCurrent.failed",
        ),
      );
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button onClick={() => void copy()} loading={start.isPending}>
          {!start.isPending ? <CopyIcon aria-hidden="true" /> : null}
          {start.isPending ? t("editCurrent.starting") : t("actions.editCurrent")}
        </Button>
      </div>
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/** Choose a plan, upload it with progress, then start the draft (AC-2). */
function PlanUpload({ siteId, label }: { siteId: string; label: string }) {
  const t = useTranslations("map.upload");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const start = useMutation(trpc.maps.startDraft.mutationOptions());
  const busy = progress !== null || start.isPending;

  const upload = async (file: File) => {
    setFailure(null);
    if (file.size > PLAN_MAX_BYTES) return setFailure(t("errors.tooLarge"));
    if (file.type && !PLAN_TYPES.includes(file.type)) return setFailure(t("errors.unsupported"));
    try {
      setProgress(0);
      const { id: sourceFileId } = await uploadFile({ kind: "layout_plan", siteId, file, onProgress: setProgress });
      setProgress(null);
      await start.mutateAsync({ siteId, from: { kind: "upload", sourceFileId } });
      await queryClient.invalidateQueries({ queryKey: trpc.maps.overview.queryKey({ siteId }) });
    } catch (error) {
      setProgress(null);
      if (error instanceof UploadError) {
        setFailure(
          t(
            error.failure === "too_large"
              ? "errors.tooLarge"
              : error.failure === "unsupported_type"
                ? "errors.unsupported"
                : "errors.failed",
          ),
        );
      } else {
        const reason = mapErrorOf(error)?.reason;
        setFailure(
          t(
            reason === "draft_exists"
              ? "errors.draftExists"
              : reason === "site_closed"
                ? "errors.siteClosed"
                : "errors.failed",
          ),
        );
      }
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={input}
        id={`${id}-file`}
        type="file"
        accept={PLAN_TYPES.join(",")}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <div>
        <Button onClick={() => input.current?.click()} loading={busy} aria-describedby={`${id}-hint`}>
          {!busy ? <FileUpIcon aria-hidden="true" /> : null}
          {progress !== null ? t("progress") : start.isPending ? t("starting") : label}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {t("hint")}
      </p>
      {progress !== null ? (
        <div
          role="progressbar"
          aria-label={t("progress")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          aria-valuetext={t("progressValue", { percent: Math.round(progress * 100) })}
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width]"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
      ) : null}
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/**
 * Discard (AC-18). A ready draft needs the lock: the caller's own (this tab's token, or a fresh one,
 * since the same admin takes their lock over silently). Another admin's lock needs a takeover first.
 */
function DiscardDialog({
  siteId,
  draft,
  open,
  onOpenChange,
}: {
  siteId: string;
  draft: Draft;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("map.discard");
  const tCommon = useTranslations("common");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const lock = useMutation(trpc.maps.lock.mutationOptions());
  const discard = useMutation(trpc.maps.discard.mutationOptions());
  const lockedByOther = draft.prepStatus === "ready" && draft.lock !== null && !draft.lock.mine;

  const confirm = async () => {
    setFailure(null);
    try {
      let lockToken: string | undefined;
      if (draft.prepStatus === "ready") {
        lockToken =
          readLockToken(draft.layoutMapId) ??
          (await lock.mutateAsync({ siteId, layoutMapId: draft.layoutMapId })).lockToken;
        writeLockToken(draft.layoutMapId, lockToken);
      }
      await discard.mutateAsync({ siteId, layoutMapId: draft.layoutMapId, lockToken });
      clearLockToken(draft.layoutMapId);
      toast.success(t("discarded", { version: draft.version }));
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: trpc.maps.overview.queryKey({ siteId }) });
    } catch (error) {
      const reason = mapErrorOf(error)?.reason;
      if (reason === "lock_lost") clearLockToken(draft.layoutMapId);
      setFailure(t(reason === "locked_by_other" || reason === "lock_lost" ? "lockedByOther" : "failed"));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setFailure(null);
        onOpenChange(next);
      }}
    >
      <DialogContent closeLabel={tCommon("close")}>
        <DialogHeader>
          <DialogTitle>{t("title", { version: draft.version })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {lockedByOther || failure ? (
          <Alert variant={failure ? "destructive" : "warning"} role={failure ? "alert" : undefined}>
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription>{failure ?? t("lockedByOther")}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("keep")}
          </Button>
          <Button
            variant="destructive"
            onClick={() => void confirm()}
            loading={lock.isPending || discard.isPending}
            disabled={lockedByOther}
          >
            {lock.isPending || discard.isPending ? t("discarding") : t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
