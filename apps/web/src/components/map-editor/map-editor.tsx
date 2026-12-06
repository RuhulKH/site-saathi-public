"use client";

import type { MapDoc } from "@site-saathi/api/modules/maps/doc";
import type { LivePlot } from "@site-saathi/api/modules/maps/linking";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@site-saathi/ui/components/empty";
import { toast } from "@site-saathi/ui/components/sonner";
import { Spinner } from "@site-saathi/ui/components/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@site-saathi/ui/components/tabs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, MapIcon, MonitorIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { NOTICE_MESSAGE_KEYS } from "@/i18n/map-keys";
import { statusById, useLivePlots } from "@/lib/live-plots";
import { mapErrorOf } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

import { AcceptDialog, type AcceptTarget } from "./accept-dialog";
import { AutoNumberDialog } from "./auto-number-dialog";
import { ChecksPanel } from "./checks-panel";
import { CanvasOverlay, RAIL, READ_ONLY_TOOLS, runRailEntry, ToolRail, TopBar } from "./editor-chrome";
import { clearBackup } from "./autosave";
import type { CanvasControls } from "./ol-canvas";
import { PlanPanel } from "./plan-panel";
import { PlotsPanel } from "./plots-panel";
import { PublishDialog } from "./publish-dialog";
import { reviewCount, ReviewPanel, stepReview } from "./review-panel";
import { ScaleDialog } from "./scale-dialog";
import { DetectionNotice, RestoreDialog, SaveRetryBar, SessionBar, TakeoverDialog } from "./session-ui";
import { SelectionPanel } from "./selection-panel";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { SplitPartsDialog } from "./split-parts-dialog";
import { createEditorStore, EditorStoreContext, type EditorStore } from "./store";
import { TablePanel } from "./table-panel";
import { TextDialog } from "./text-dialog";
import { useDraftAnalysis } from "./use-checks";
import { useDraftSession } from "./use-draft-session";

const OlCanvas = dynamic(() => import("./ol-canvas").then((mod) => mod.OlCanvas), { ssr: false });

type Draft = inferRouterOutputs<AppRouter>["maps"]["draft"];

const WIDE_QUERY = "(min-width: 1024px)";

/** Whether the screen is wide enough to mount the editor at all: a phone never loads it or takes the lock. */
function useWideScreen() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(WIDE_QUERY);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
}

type EditorScreenProps = { siteId: string; siteName: string; mapHref: Route };

/**
 * The map editor (spec 0007, AC-19): full screen, at 1024 px and wider (AC-23). It opens the site's
 * ready draft, takes the edit lock (read only when another admin holds it), and saves and publishes
 * the document it holds in its own store.
 */
export function MapEditorScreen({ siteId, siteName, mapHref }: EditorScreenProps) {
  const t = useTranslations("mapEditor");
  const trpc = useTRPC();
  const wide = useWideScreen();
  const overview = useQuery({ ...trpc.maps.overview.queryOptions({ siteId }), enabled: wide });
  const draftInfo = overview.data?.draft ?? null;
  const ready = draftInfo?.prepStatus === "ready";
  const draft = useQuery({
    ...trpc.maps.draft.queryOptions({ siteId, layoutMapId: draftInfo?.layoutMapId ?? "" }),
    enabled: wide && ready,
    // The editor holds the document from here on; it never refetches over the admin's work.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (!wide) {
    return (
      <StatusScreen icon={MonitorIcon} title={t("narrow.title")} description={t("narrow.description")}>
        <Link href={mapHref} className={buttonVariants()}>
          {t("narrow.back")}
        </Link>
      </StatusScreen>
    );
  }
  if (overview.isPending || (ready && draft.isPending)) {
    return (
      <div className="flex h-dvh items-center justify-center gap-3 bg-background text-heading" role="status">
        <Spinner className="size-6 text-primary" />
        {t("status.loading")}
      </div>
    );
  }
  if (overview.isError || draft.isError) {
    return (
      <StatusScreen icon={CircleAlertIcon} title={t("status.loadFailed")}>
        <Button onClick={() => void (overview.isError ? overview.refetch() : draft.refetch())}>
          {t("status.retry")}
        </Button>
      </StatusScreen>
    );
  }
  if (!draftInfo || !ready || !draft.data) {
    const status = draftInfo?.prepStatus;
    const [title, description] =
      status === "pending"
        ? [t("status.preparingTitle"), t("status.preparingDescription")]
        : status === "detecting"
          ? [t("status.findingPlotsTitle"), t("status.findingPlotsDescription")]
          : [t("status.noDraftTitle"), t("status.noDraftDescription")];
    return (
      <StatusScreen icon={MapIcon} title={title} description={description}>
        <Link href={mapHref} className={buttonVariants()}>
          {t("back")}
        </Link>
      </StatusScreen>
    );
  }

  return (
    <EditorWorkspace
      key={draftInfo.layoutMapId}
      siteId={siteId}
      siteName={siteName}
      mapHref={mapHref}
      layoutMapId={draftInfo.layoutMapId}
      draft={draft.data}
      firstPublish={overview.data?.published === null}
    />
  );
}

function StatusScreen({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: typeof MapIcon;
  title: string;
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <Empty className="max-w-lg rounded-xl border bg-card shadow-card">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Icon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          {description ? <EmptyDescription>{description}</EmptyDescription> : null}
        </EmptyHeader>
        {children ? <EmptyContent>{children}</EmptyContent> : null}
      </Empty>
    </main>
  );
}

const RAIL_KEYS = new Map(RAIL.map((entry) => [entry.key.toLowerCase(), entry.id]));
const NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

type PanelTab = "selection" | "review" | "plots" | "table" | "checks" | "plan";

function EditorWorkspace({
  siteId,
  siteName,
  mapHref,
  layoutMapId,
  draft,
  firstPublish,
}: EditorScreenProps & { layoutMapId: string; draft: Draft; firstPublish: boolean }) {
  const t = useTranslations("mapEditor");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const canvasWidth = draft.canvasWidth!;
  const canvasHeight = draft.canvasHeight!;
  const [store] = useState<EditorStore>(() =>
    createEditorStore({
      doc: draft.doc as MapDoc,
      canvas: { width: canvasWidth, height: canvasHeight },
      revision: draft.revision,
      readOnly: true,
    }),
  );
  const doc = useStore(store, (state) => state.doc);
  const saving = useStore(store, (state) => state.saving);
  const controls = useRef<CanvasControls | null>(null);
  // A draft with detected shapes opens on the Review tab (spec 0008, AC-12).
  const [tab, setTab] = useState<PanelTab>(() =>
    draft.doc.shapes.some((shape) => shape.needsReview) || draft.doc.scaleLine?.needsReview ? "review" : "selection",
  );
  const [accepting, setAccepting] = useState<AcceptTarget | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishFailure, setPublishFailure] = useState<string | null>(null);
  const [takeoverOpen, setTakeoverOpen] = useState(false);

  const session = useDraftSession({ siteId, layoutMapId, store });
  const publish = useMutation(trpc.maps.publish.mutationOptions());
  // The site's live plots with their live statuses, so Checks shows a republish error before the publish
  // refuses it (AC-14); the publish still rechecks against the rows it locks (AC-15).
  const plotList = useQuery(trpc.plots.list.queryOptions({ siteId }));
  const snapshot = useLivePlots(siteId);
  const livePlots = useMemo((): LivePlot[] | null => {
    if (!plotList.data || !snapshot.data) return null;
    const statuses = statusById(snapshot.data);
    return plotList.data.plots.map((plot) => ({ ...plot, status: statuses.get(plot.id)?.status ?? "available" }));
  }, [plotList.data, snapshot.data]);
  const checkContext = useMemo(
    () => ({ canvas: { width: canvasWidth, height: canvasHeight }, plots: livePlots }),
    [canvasWidth, canvasHeight, livePlots],
  );
  const notes = useMemo(() => (draft.detection ? { notes: draft.detection.notes } : null), [draft.detection]);
  const { report, review } = useDraftAnalysis(doc, checkContext, notes);
  // The Review tab shows while anything needs review; once it empties, Checks takes its place.
  const showReview = reviewCount(review) > 0 || review.scaleNeedsConfirm;
  const activeTab = tab === "review" && !showReview ? "checks" : tab;

  // The canvas badges follow the review groups (spec 0008, AC-13).
  useEffect(() => {
    const marks: Record<string, "matched" | "look"> = {};
    for (const id of review.matched) marks[id] = "matched";
    for (const item of review.needsLook) marks[item.shapeId] = "look";
    store.getState().setReviewMarks(marks);
  }, [review, store]);

  // `[` and `]` step through the plots needing a look, from anywhere in the editor (AC-12).
  const stepFromKeyboard = useEffectEvent((direction: 1 | -1) => {
    const next = stepReview(review.needsLook, store.getState().selection, direction);
    if (!next) return;
    store.getState().focusShapes([next]);
    setTab("review");
  });
  // Reasons typed for warnings, by check id; kept while the editor is open (AC-12).
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const confirmPublish = async (acknowledgements: { checkId: string; reason: string }[]) => {
    setPublishFailure(null);
    if (!(await session.saveNow())) {
      setPublishFailure(store.getState().readOnly ? null : t("errors.saveFailed"));
      if (store.getState().readOnly) setPublishOpen(false);
      return;
    }
    const token = session.lockToken.current;
    if (!token) return setPublishOpen(false);
    try {
      const result = await publish.mutateAsync({
        siteId,
        layoutMapId,
        lockToken: token,
        baseRevision: store.getState().revision,
        acknowledgements,
      });
      session.forgetLock();
      void clearBackup(layoutMapId);
      toast.success(
        t("publish.published", {
          version: result.version,
          created: result.plotsCreated,
          updated: result.plotsUpdated,
          removed: result.plotsRemoved,
        }),
      );
      await queryClient.invalidateQueries({ queryKey: trpc.maps.overview.pathKey() });
      router.push(mapHref);
    } catch (error) {
      const refusal = mapErrorOf(error);
      const { text } = session.handleRefusal(error, t("errors.publishFailed"));
      if (store.getState().readOnly) {
        setPublishOpen(false);
        return;
      }
      setPublishFailure(text);
      if (refusal?.reason === "checks_failed") setTab("checks");
    }
  };

  // Shortcuts (AC-23): tools on single keys, `?` for help, Delete, arrow nudges, undo and redo, and
  // Ctrl+S, never while typing.
  const saveFromKeyboard = useEffectEvent(() => void session.saveNow());
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']");
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const state = store.getState();
      if (mod && key === "s") {
        event.preventDefault();
        saveFromKeyboard();
        return;
      }
      if (typing) return;
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        state.redo();
        return;
      }
      if (mod || event.altKey) return;
      if (event.key === "?") {
        event.preventDefault();
        setHelpOpen(true);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        state.deleteSelection();
        return;
      }
      if (event.key === "[" || event.key === "]") {
        event.preventDefault();
        stepFromKeyboard(event.key === "]" ? 1 : -1);
        return;
      }
      // Arrows move the selection only from the canvas, so they keep working in tabs, lists, and menus.
      const nudge = NUDGES[event.key];
      if (nudge && (target === document.body || target?.closest(".map-editor-canvas")) && state.selection.length > 0) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        state.moveSelection(nudge[0] * step, nudge[1] * step);
        return;
      }
      const entry = RAIL_KEYS.get(key);
      if (entry && (!state.readOnly || READ_ONLY_TOOLS.includes(entry))) runRailEntry(entry, state);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store]);

  // A split, merge, or measure that changed nothing says why (AC-5).
  const tNotice = useTranslations("mapEditor");
  const showNotice = useEffectEvent((reason: keyof typeof NOTICE_MESSAGE_KEYS) =>
    toast.error(tNotice(NOTICE_MESSAGE_KEYS[reason])),
  );
  useEffect(
    () =>
      store.subscribe((state, previous) => {
        if (state.notice && state.notice !== previous.notice) showNotice(state.notice.reason);
      }),
    [store],
  );

  // Leaving with unsaved changes asks first.
  const dirty = useStore(store, (state) => state.doc !== state.savedDoc && !state.readOnly);
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [dirty]);

  return (
    <EditorStoreContext.Provider value={store}>
      <div className="flex h-dvh flex-col bg-background">
        <TopBar
          siteName={siteName}
          version={draft.version}
          mapHref={mapHref}
          errorCount={report.errors.length}
          onSave={() => void session.saveNow()}
          onValidate={() => setTab("checks")}
          onPublish={() => {
            setPublishFailure(null);
            setPublishOpen(true);
          }}
        />
        <SessionBar
          banner={session.banner}
          takingOver={session.takingOver}
          onTakeOver={() => (session.banner?.kind === "free" ? void session.takeOver(false) : setTakeoverOpen(true))}
        />
        <DetectionNotice layoutMapId={layoutMapId} report={draft.detection} mapHref={mapHref} />
        <SaveRetryBar onRetry={() => void session.saveNow()} />
        <div className="flex min-h-0 flex-1">
          <ToolRail onHelp={() => setHelpOpen(true)} />
          <main className="relative min-w-0 flex-1">
            <OlCanvas
              backgroundUrl={`/files/${draft.backgroundFileId}`}
              width={canvasWidth}
              height={canvasHeight}
              label={t("canvas.label")}
              controls={controls}
            />
            <CanvasOverlay controls={controls} sourcePages={draft.sourcePages} />
          </main>
          <aside aria-label={t("panel.label")} className="flex w-md shrink-0 flex-col border-l bg-card">
            <Tabs value={activeTab} onValueChange={(value) => setTab(value as PanelTab)} className="min-h-0 flex-1">
              <TabsList className="mx-3 mt-3 flex-wrap">
                <TabsTrigger value="selection" className="px-2.5 text-sm">
                  {t("panel.selection")}
                </TabsTrigger>
                {showReview ? (
                  <TabsTrigger value="review" className="px-2.5 text-sm">
                    {t("panel.reviewCount", { count: reviewCount(review) })}
                  </TabsTrigger>
                ) : null}
                <TabsTrigger value="plots" className="px-2.5 text-sm">
                  {t("panel.plots")}
                </TabsTrigger>
                <TabsTrigger value="table" className="px-2.5 text-sm">
                  {t("panel.table")}
                </TabsTrigger>
                <TabsTrigger value="checks" className="px-2.5 text-sm">
                  {report.errors.length > 0
                    ? t("panel.checksCount", { count: report.errors.length })
                    : t("panel.checks")}
                </TabsTrigger>
                <TabsTrigger value="plan" className="px-2.5 text-sm">
                  {t("panel.plan")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="selection" className="min-h-0 overflow-y-auto">
                <SelectionPanel />
              </TabsContent>
              {showReview ? (
                <TabsContent value="review" className="min-h-0 overflow-y-auto">
                  <ReviewPanel
                    review={review}
                    detection={draft.detection}
                    hasTable={doc.planTable.length > 0}
                    onAccept={setAccepting}
                  />
                </TabsContent>
              ) : null}
              <TabsContent value="plots" className="min-h-0 overflow-y-auto">
                <PlotsPanel report={report} />
              </TabsContent>
              <TabsContent value="table" className="min-h-0 overflow-y-auto">
                <TablePanel />
              </TabsContent>
              <TabsContent value="checks" className="min-h-0 overflow-y-auto">
                <ChecksPanel report={report} />
              </TabsContent>
              <TabsContent value="plan" className="min-h-0 overflow-y-auto">
                <PlanPanel detection={draft.detection} />
              </TabsContent>
            </Tabs>
          </aside>
        </div>
      </div>
      <ScaleDialog />
      <TextDialog />
      <SplitPartsDialog />
      <AutoNumberDialog />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <AcceptDialog
        target={accepting}
        onClose={() => setAccepting(null)}
        onConfirm={(target) => {
          store.getState().markReviewed(target.ids);
          setAccepting(null);
        }}
      />
      <TakeoverDialog
        open={takeoverOpen}
        onOpenChange={setTakeoverOpen}
        holderName={session.banner?.kind === "held" ? session.banner.name : ""}
        takingOver={session.takingOver}
        onConfirm={async () => {
          await session.takeOver(true);
          setTakeoverOpen(false);
        }}
      />
      <RestoreDialog backup={session.backup} onRestore={session.restoreBackup} onDrop={session.dropBackup} />
      <PublishDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        version={draft.version}
        firstPublish={firstPublish}
        context={checkContext}
        reasons={reasons}
        onReasonsChange={setReasons}
        publishing={publish.isPending || saving}
        failure={publishFailure}
        onConfirm={(acknowledgements) => void confirmPublish(acknowledgements)}
      />
    </EditorStoreContext.Provider>
  );
}
