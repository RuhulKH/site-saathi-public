"use client";

import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@site-saathi/ui/components/empty";
import { Input } from "@site-saathi/ui/components/input";
import { Label } from "@site-saathi/ui/components/label";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { Spinner } from "@site-saathi/ui/components/spinner";
import { Switch } from "@site-saathi/ui/components/switch";
import { cn } from "@site-saathi/ui/lib/utils";
import { isLive, MAX_PLOTS_PER_SAVE } from "@site-saathi/api/modules/allocations/rules";
import { isSetAside } from "@site-saathi/api/modules/plots/set-aside-rules";
import { useQuery } from "@tanstack/react-query";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  HistoryIcon,
  LandPlotIcon,
  LinkIcon,
  ListChecksIcon,
  SearchXIcon,
  TableIcon,
} from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { PlotActionPanel } from "@/components/domain/plot-action-panel";
import { PlotTile } from "@/components/domain/plot-tile";
import { ReleaseHoldDialog, type ReleasableHold } from "@/components/domain/release-hold-dialog";
import { StatusLegend } from "@/components/domain/status-legend";
import { MapErrorBoundary } from "@/components/map-viewer/map-error-boundary";
import { isPhone, SiteMap, type MapControls } from "@/components/map-viewer/site-map";
import { SEARCH_SETTLE_MS } from "@/components/map-viewer/viewer-rules";
import { siteHref } from "@/components/shell/nav-config";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { statusById, useLivePlots } from "@/lib/live-plots";
import type { BoardViewer } from "@/lib/site-access";
import type { ServerClock } from "@/lib/use-server-now";
import { useTRPC } from "@/utils/trpc";

import {
  countByStatus,
  exactPlotOf,
  filterTiles,
  hasActiveFilters,
  joinStatuses,
  NO_FILTERS,
  priceResultsOf,
  shownPricesOf,
  sizeOptionsOf,
  sortTiles,
  type AllocationSets,
  type BoardFilters,
  type BoardTile,
  type ListSort,
} from "./board-filters";
import { BrokerHoldDialog } from "./broker-hold-dialog";
import {
  PlotBrokers,
  useBrokerPlotActions,
  type BrokerHold,
  type OwnAllocation,
  type PlotBroker,
} from "./broker-plot-actions";
import { useCustomerPlotActions } from "./customer-plot-actions";
import { BrokerHoldsList, HeldSummary } from "./held-summary";
import { HoldBanner, HoldEndedNotice } from "./hold-banner";
import { PlanTableSheet } from "./plan-table-sheet";
import { PlotPrice, type CurrentList } from "./plot-price";
import { PlotSalePrice } from "./plot-sale-price";
import { RequestDialog } from "./request-dialog";
import { PickTools, SelectBar } from "./select-mode";
import { useSenderRequestActions } from "./sender-request-actions";
import { MakeAvailableDialog, SetAsideDialog, type SetAsideDetail } from "./set-aside-dialog";
import { ListSortSelect, PlotsToolbar, ViewSwitch } from "./plots-toolbar";
import {
  addressWithView,
  openingViewOf,
  plotLinkOf,
  readStoredShowPlan,
  readStoredView,
  SHOW_PLAN_STORAGE_KEY,
  storeShowPlan,
  storeView,
  VIEW_STORAGE_KEY,
  type PlotsView,
} from "./plots-view";
import { SetAsideFacts, useSetAsideDetail, useStaffPlotActions } from "./staff-plot-actions";

/**
 * `plots.list` and `maps.published` change only on a publish, whose `map.published` event refetches
 * them (spec 0007), so the server rendered copies stay fresh for a while instead of refetching the
 * moment the page hydrates.
 */
const HYDRATED_STALE_MS = 60_000;

/** The map fills the screen under the shell and the toolbar, and is never shorter than 320px. */
const MAP_HEIGHT = "h-[max(20rem,calc(100dvh-22rem))] md:h-[max(24rem,calc(100dvh-22rem))]";

/** Follows another tab's change to one of this device's choices. */
const subscribeTo = (key: string) => (onChange: () => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
};
const subscribeToStoredView = subscribeTo(VIEW_STORAGE_KEY);
const subscribeToShowPlan = subscribeTo(SHOW_PLAN_STORAGE_KEY);

/** The server knows no device memory; the browser reads it right after hydrating. */
const noStoredView = () => null;
const noStoredShowPlan = () => false;

/**
 * What opened the panel: a search keeps its focus in the search box (AC-6); the plan table gets it
 * back when the panel closes.
 */
type OpenedBy = "map" | "list" | "search" | "link" | "banner" | "table";

type PlotsScreenProps = {
  siteId: string;
  viewer: BoardViewer;
  /** `audit.view` holders get a History link in the plot panel (spec 0006). */
  canViewHistory: boolean;
  /** `site.edit` holders get a Map setup link while no map is published. */
  canSetUpMap: boolean;
  /** `booking.view` holders (every site role) see a Booked plot's sale price, as far as the server shows it (spec 0010, AC-11). */
  canViewBookings: boolean;
  /** Spec 0016, AC-13: `hold.view` in full (admins, staff, land owners): the plot panel shows a hold's time left. */
  canViewHolds?: boolean;
  /** `plot.reserve` holders (builder admins) set plots aside and make them Available (spec 0014, AC-1, AC-2). */
  canSetAside: boolean;
  /** Site staff and brokers request Reserved and Owner share plots for buyers they name (spec 0014, AC-6). */
  canRequestForBuyer: boolean;
  /** `plot.view_set_aside` holders see why a plot is set aside: land owners and accountants read only (spec 0014, AC-5). */
  canViewSetAside: boolean;
  /** `plot.assign_broker` holders (builder admins) allocate plots to brokers and remove them (spec 0015, AC-1, AC-4). */
  canAllocate: boolean;
  /** `allocation.view` in mode `all` (builder admins and staff) see every plot's brokers (spec 0015, AC-13). */
  canViewAllocations: boolean;
  /** The view the address asks for (`view`, or the Map for a `plot` link), read on the server. */
  urlView: PlotsView | null;
  /** The plot number a `?plot=` link names (AC-11), read on the server. */
  plotParam: string | null;
};

/**
 * Plots (spec 0009, AC-1): the site's plots as a live Map and as the List (spec 0005's status board),
 * sharing one search, one set of filters, the legend with counts, and one plot panel, so switching
 * views keeps them. Statuses come from the live store, so every open screen shows a change within a
 * second (spec 0005, AC-10).
 */
export function PlotsScreen({
  siteId,
  viewer,
  canViewHistory,
  canSetUpMap,
  canViewBookings,
  canViewHolds = false,
  canSetAside,
  canRequestForBuyer,
  canViewSetAside,
  canAllocate,
  canViewAllocations,
  urlView,
  plotParam,
}: PlotsScreenProps) {
  const t = useTranslations("booking");
  const tPlots = useTranslations("plots");
  const tAll = useTranslations();
  const trpc = useTRPC();
  const plots = useQuery({ ...trpc.plots.list.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });
  const published = useQuery({ ...trpc.maps.published.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });
  // Spec 0010: the list in force prices every plot here; `prices.changed` refetches it (useLivePlots).
  const prices = useQuery({ ...trpc.prices.current.queryOptions({ siteId }), staleTime: HYDRATED_STALE_MS });
  // A customer's own active hold, for the banner and the panel's Release (AC-15: only their own). Spec 0015, AC-8: a
  // broker's holds, the ones credited to them, for "Held by you for {buyer}" and Release.
  const ownHolds = useQuery({
    ...trpc.holds.listActive.queryOptions({ siteId }),
    enabled: viewer === "customer" || viewer === "broker",
  });
  const ownHold = viewer === "customer" ? (ownHolds.data?.holds[0] ?? null) : null;
  // Spec 0016, AC-13: Postgres's clock as the hold list reported it, for the banner's countdown and (spec 0018, AC-16)
  // the selection gate.
  const holdClock = ownHolds.data ? { now: ownHolds.data.now, receivedAt: ownHolds.dataUpdatedAt } : null;
  const brokerHolds = useMemo(
    () =>
      new Map<string, BrokerHold>(
        viewer === "broker"
          ? (ownHolds.data?.holds ?? []).map((hold) => [
              hold.plot.id,
              {
                id: hold.id,
                plotNumber: hold.plot.number,
                buyerName: hold.customer.name,
                expiresAt: hold.expiresAt,
                tokenPaid: hold.token !== null,
              },
            ])
          : [],
      ),
    [viewer, ownHolds.data],
  );
  // Spec 0015, AC-7, AC-13: live allocations, a broker's own rows only. Read only by the roles allowed to, since a
  // refused read would replace the page.
  const allocations = useQuery({
    ...trpc.allocations.list.queryOptions({ siteId }),
    enabled: viewer === "broker" || canViewAllocations,
  });
  const mine = useMemo(() => {
    if (viewer !== "broker") return new Map<string, OwnAllocation>();
    const now = new Date();
    return new Map(
      (allocations.data?.allocations ?? [])
        .filter((row) => isLive(row, now))
        .map((row) => [row.plotId, { exclusive: row.exclusive, expiresAt: row.expiresAt }]),
    );
  }, [viewer, allocations.data]);
  const mineIds = useMemo(() => (viewer === "broker" ? new Set(mine.keys()) : undefined), [viewer, mine]);
  // Spec 0015, AC-13: every plot's live brokers and the site's brokers with their counts, for admins and staff.
  const brokerOptions = useQuery({ ...trpc.allocations.brokers.queryOptions({ siteId }), enabled: canViewAllocations });
  const plotBrokers = useMemo(() => {
    const byPlot = new Map<string, PlotBroker[]>();
    if (!canViewAllocations) return byPlot;
    const now = new Date();
    for (const row of allocations.data?.allocations ?? []) {
      if (!isLive(row, now)) continue;
      byPlot.set(row.plotId, [...(byPlot.get(row.plotId) ?? []), row]);
    }
    return byPlot;
  }, [canViewAllocations, allocations.data]);
  const allocationSets = useMemo<AllocationSets>(
    () => ({
      brokersOf: new Map([...plotBrokers].map(([plotId, rows]) => [plotId, new Set(rows.map((row) => row.brokerId))])),
      mine: mineIds ?? new Set(),
      heldByMe: new Set(brokerHolds.keys()),
    }),
    [plotBrokers, mineIds, brokerHolds],
  );
  // A customer's list changes only with their own plot (or their own action, which refetches it),
  // so other plots' events leave it alone. A hold staff place for them shows at the next sync. A broker's lists
  // follow their own plots and holds the same way (spec 0015).
  const live = useLivePlots(
    siteId,
    viewer === "customer"
      ? { listsFollow: (plotId) => plotId === ownHold?.plot.id }
      : viewer === "broker"
        ? { listsFollow: (plotId) => mine.has(plotId) || brokerHolds.has(plotId) }
        : {},
  );

  // Spec 0016, AC-13: the hold the banner last showed. When the list stops returning it and the buyer did not release
  // it here, it expired or staff released it, and the banner's place says so until dismissed. A booking ends it too,
  // but then its plot is Booked, which says so itself.
  const [shownHold, setShownHold] = useState<{ id: string; plotId: string; plotNumber: string } | null>(null);
  const [releasedHere, setReleasedHere] = useState<string | null>(null);
  const [endedPlotNumber, setEndedPlotNumber] = useState<string | null>(null);
  const listedId = ownHolds.data ? (ownHold?.id ?? null) : (shownHold?.id ?? null);
  if (listedId !== (shownHold?.id ?? null)) {
    const ended =
      shownHold !== null &&
      shownHold.id !== releasedHere &&
      statusById(live.data).get(shownHold.plotId)?.status !== "booked";
    setEndedPlotNumber(ownHold ? null : ended ? shownHold.plotNumber : endedPlotNumber);
    setShownHold(ownHold ? { id: ownHold.id, plotId: ownHold.plot.id, plotNumber: ownHold.plot.number } : null);
  }

  const [filters, setFilters] = useState<BoardFilters>(NO_FILTERS);
  // Spec 0010, AC-10: the List's order; like the filters, it lasts until the page is left.
  const [sort, setSort] = useState<ListSort>("plot_order");
  // The plot whose panel shows, with its number as it was then: a republish may take the plot away.
  const [selection, setSelection] = useState<{ id: string; number: string } | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [openedBy, setOpenedBy] = useState<OpenedBy>("list");
  // Counts openings of the panel: each one starts fresh, even on the same plot.
  const [opening, setOpening] = useState(0);
  // Spec 0014, AC-3: Select mode, for builder admins: tap plots to pick them, then act on all of them at once.
  const [selecting, setSelecting] = useState(false);
  const [pickedPlots, setPickedPlots] = useState<ReadonlySet<string>>(() => new Set());
  const [selectSummary, setSelectSummary] = useState<string | null>(null);
  // Spec 0015, AC-5: Lasso on the Map, while in Select mode.
  const [lassoOn, setLassoOn] = useState(false);
  const [releasing, setReleasing] = useState<ReleasableHold | null>(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const controls = useRef<MapControls | null>(null);
  // A fly to the screen asked for (a search, a link, the hold banner); it runs once the map is drawn.
  const [flight, setFlight] = useState<{ plotId: string; seq: number; reveal: boolean } | null>(null);
  const flown = useRef(0);
  const requestFly = (plotId: string, reveal = true) =>
    setFlight((last) => ({ plotId, seq: (last?.seq ?? 0) + 1, reveal }));
  const loading = plots.isPending || live.isPending;
  const failed = plots.isError || live.isError;

  // AC-2: the view the person picked here, else the address, else this device's last pick, else the Map.
  const stored = useSyncExternalStore(subscribeToStoredView, readStoredView, noStoredView);
  const [picked, setPicked] = useState<PlotsView | null>(null);
  const [mapFailed, setMapFailed] = useState(false);
  const map = published.data ?? null;
  // Still loading (or failed to load) keeps the Map possible; only "no published map" rules it out.
  const hasMap = published.data !== null && !mapFailed;
  const view = openingViewOf({ hasMap, asked: picked ?? urlView, stored });

  const tiles = useMemo(() => joinStatuses(plots.data?.plots ?? [], live.data), [plots.data, live.data]);
  const onMap = useMemo(
    () => new Set(map?.shapes.flatMap((shape) => (shape.kind === "plot" && shape.plotId ? [shape.plotId] : []))),
    [map],
  );
  // Spec 0010: each plot's price under the list in force, once per plot list and list (never per status
  // event); then the price each plot shows now, which the tiles, the price filter, and the sort read.
  const priceResults = useMemo(
    () => priceResultsOf(plots.data?.plots ?? [], prices.data?.list),
    [plots.data, prices.data],
  );
  const shownPrices = useMemo(() => shownPricesOf(tiles, priceResults), [tiles, priceResults]);
  const shown = useMemo(
    () => filterTiles(tiles, filters, onMap, shownPrices, allocationSets),
    [tiles, filters, onMap, shownPrices, allocationSets],
  );
  const listed = useMemo(() => sortTiles(shown, sort, shownPrices), [shown, sort, shownPrices]);
  const counts = useMemo(() => countByStatus(tiles), [tiles]);
  const sizes = useMemo(() => sizeOptionsOf(plots.data?.plots ?? []), [plots.data]);
  const numbers = useMemo(() => new Map((plots.data?.plots ?? []).map((plot) => [plot.id, plot.number])), [plots.data]);
  const statuses = useMemo(() => new Map(tiles.map((tile) => [tile.id, tile.status])), [tiles]);
  // The plan table's rows by printed number: the plot each names, when it has a shape on the map.
  const drawnByNumber = useMemo(
    () => new Map(tiles.filter((tile) => onMap.has(tile.id)).map((tile) => [tile.number.toLowerCase(), tile])),
    [tiles, onMap],
  );
  const narrowed = hasActiveFilters(filters);
  const matches = useMemo(() => (narrowed ? new Set(shown.map((tile) => tile.id)) : null), [narrowed, shown]);
  const selected = tiles.find((tile) => tile.id === selection?.id) ?? null;

  // AC-6: what the search names, for the map's notices and its fly to.
  const searched = filters.query.trim();
  const exact = exactPlotOf(tiles, searched);
  const noPlot =
    searched !== "" &&
    tiles.length > 0 &&
    !tiles.some((tile) => tile.number.toLowerCase().startsWith(searched.toLowerCase()));
  const exactOffMap = exact && map && !onMap.has(exact.id) ? exact : null;
  // AC-18: plots the published map does not draw.
  const notOnMap = map ? tiles.filter((tile) => !onMap.has(tile.id)).length : 0;
  const mapReady = view === "map" && map !== null && !loading;

  useEffect(() => {
    if (!flight || flight.seq === flown.current || !mapReady || !controls.current) return;
    flown.current = flight.seq;
    controls.current.flyTo(flight.plotId, { reveal: flight.reveal });
  }, [flight, mapReady]);

  // AC-8: a republish redraws the map in place. An open panel stays while its plot still has a
  // shape, and otherwise closes with a notice.
  const version = map?.version ?? null;
  const [drawnVersion, setDrawnVersion] = useState(version);
  const [removed, setRemoved] = useState<{ number: string; version: number } | null>(null);
  if (version !== drawnVersion) {
    setDrawnVersion(version);
    if (map && view === "map" && panelOpen && selection && !onMap.has(selection.id)) {
      setPanelOpen(false);
      setRemoved({ number: selection.number, version: map.version });
    }
  }
  useEffect(() => {
    if (removed) toast(tPlots("map.noLongerOnMap", { number: removed.number }));
  }, [removed, tPlots]);

  // AC-6: once typing has stopped, a search naming exactly one plot flies there and opens it, once
  // per number; focus stays in the search box.
  const exactId = exact && !exactOffMap ? exact.id : null;
  const exactNumber = exact?.number ?? null;
  useEffect(() => {
    if (view !== "map" || exactId === null || exactNumber === null) return;
    const timer = setTimeout(() => {
      // No reveal: a phone keeps the search box on screen while typing.
      setFlight((last) => ({ plotId: exactId, seq: (last?.seq ?? 0) + 1, reveal: false }));
      setSelection({ id: exactId, number: exactNumber });
      setOpening((count) => count + 1);
      setOpenedBy("search");
      setPanelOpen(true);
    }, SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [view, exactId, exactNumber]);

  // AC-11: a `?plot=` link opens that plot once the plots are in, in the view the address picked.
  const [link, setLink] = useState<{ number: string; found: boolean | null } | null>(
    plotParam ? { number: plotParam, found: null } : null,
  );
  if (link?.found === null && !loading && !failed && !published.isPending) {
    const tile = exactPlotOf(tiles, link.number);
    setLink({ ...link, found: tile !== null });
    if (tile) {
      setSelection({ id: tile.id, number: tile.number });
      setOpening((count) => count + 1);
      setOpenedBy("link");
      setPanelOpen(true);
      if (view === "map" && onMap.has(tile.id)) requestFly(tile.id);
    }
  }

  // AC-9: the open plot's status changes from the live stream are said once each, politely.
  const watched = panelOpen && selected ? selected : null;
  const [heard, setHeard] = useState<{ id: string; version: number } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  if (watched === null) {
    if (heard !== null) {
      setHeard(null);
      setAnnouncement("");
    }
  } else if (heard?.id !== watched.id) {
    setHeard({ id: watched.id, version: watched.statusVersion });
    setAnnouncement("");
  } else if (watched.statusVersion > heard.version) {
    setHeard({ id: watched.id, version: watched.statusVersion });
    setAnnouncement(tPlots("announce", { number: watched.number, status: tAll(STATUS_MESSAGE_KEYS[watched.status]) }));
  }

  // AC-13: the plan drawing behind the map. It starts off, each device remembers the choice, and it
  // downloads only while on; it goes quietly when the switch turns off for this viewer.
  const storedShowPlan = useSyncExternalStore(subscribeToShowPlan, readStoredShowPlan, noStoredShowPlan);
  const [showPlanPicked, setShowPlanPicked] = useState<boolean | null>(null);
  const [planLoaded, setPlanLoaded] = useState<string | null>(null);
  const planHref = map?.planImage ? `/files/${map.planImage.fileId}` : null;
  const showPlan = planHref !== null && view === "map" && (showPlanPicked ?? storedShowPlan);
  const planLoading = showPlan && planLoaded !== planHref;
  const [tableOpen, setTableOpen] = useState(false);

  const openPlot = (tile: Pick<BoardTile, "id" | "number">, from: OpenedBy) => {
    setSelection({ id: tile.id, number: tile.number });
    setOpening((count) => count + 1);
    setOpenedBy(from);
    setPanelOpen(true);
  };

  const pickView = (next: PlotsView) => {
    setPicked(next);
    storeView(next);
    // The address follows without a history entry or a server render (Next's native history support).
    window.history.replaceState(window.history.state, "", addressWithView(window.location.href, next));
  };

  /** Leaving or entering Select mode starts with nothing picked. */
  const toggleSelecting = () => {
    setSelecting((on) => !on);
    setPickedPlots(new Set());
    setSelectSummary(null);
    setLassoOn(false);
    setPanelOpen(false);
  };
  const togglePick = (plotId: string) => {
    if (!pickedPlots.has(plotId) && pickedPlots.size >= MAX_PLOTS_PER_SAVE) {
      toast.error(tPlots("select.tooMany"));
      return;
    }
    const next = new Set(pickedPlots);
    if (next.has(plotId)) next.delete(plotId);
    else next.add(plotId);
    setPickedPlots(next);
  };
  /** Adds plots to the picks (Pick by number, Pick all shown, Lasso); false, adding none, past the cap (spec 0015). */
  const pickMany = (plotIds: readonly string[]) => {
    const next = new Set([...pickedPlots, ...plotIds]);
    if (next.size > MAX_PLOTS_PER_SAVE) return false;
    setPickedPlots(next);
    return true;
  };

  const openRelease = (hold: ReleasableHold) => {
    // Spec 0014: the customer's own hold from a set aside plot says where the plot goes back to.
    setReleasing(hold.id === ownHold?.id ? { ...hold, restoreStatus: ownHold.restoreStatus } : hold);
    setReleaseOpen(true);
  };

  const retry = () => {
    void plots.refetch();
    void live.refetch();
  };

  return (
    <div className="flex flex-col gap-5">
      {ownHold ? (
        <HoldBanner
          plotNumber={ownHold.plot.number}
          expiresAt={ownHold.expiresAt}
          clock={holdClock}
          tokenPaid={ownHold.token !== null}
          // AC-10: Show on map when the plot is drawn on a published map, else Show in List.
          showOn={map && onMap.has(ownHold.plot.id) ? "map" : "list"}
          onShow={() => {
            const onTheMap = map !== null && onMap.has(ownHold.plot.id);
            pickView(onTheMap ? "map" : "list");
            openPlot(ownHold.plot, "banner");
            if (onTheMap) requestFly(ownHold.plot.id);
          }}
          onRelease={() => openRelease({ id: ownHold.id, plotNumber: ownHold.plot.number })}
        />
      ) : endedPlotNumber ? (
        <HoldEndedNotice plotNumber={endedPlotNumber} onDismiss={() => setEndedPlotNumber(null)} />
      ) : null}

      <section
        aria-labelledby="board-plots"
        className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-card md:gap-5 md:p-5"
      >
        <h2 id="board-plots" className="sr-only">
          {t("board.plotsLabel")}
        </h2>
        <PlotsToolbar
          filters={filters}
          onChange={setFilters}
          counts={counts}
          sizes={sizes}
          disabled={loading || failed}
          brokers={canViewAllocations ? (brokerOptions.data?.brokers ?? []) : null}
          brokerViewer={viewer === "broker"}
          viewSwitch={
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3 md:justify-end">
              {map && map.planTableRows > 0 ? (
                <Button variant="outline" onClick={() => setTableOpen(true)}>
                  <TableIcon data-icon="inline-start" aria-hidden="true" />
                  {tPlots("planTable.button")}
                </Button>
              ) : null}
              {planHref && view === "map" ? (
                <label className="flex min-h-hit items-center gap-3 text-sm font-semibold text-heading">
                  <Switch
                    checked={showPlan}
                    onCheckedChange={(on) => {
                      setShowPlanPicked(on);
                      storeShowPlan(on);
                    }}
                  />
                  {tPlots("showPlan.label")}
                  {planLoading ? <Spinner label={tPlots("showPlan.loading")} /> : null}
                </label>
              ) : null}
              {canSetAside || canAllocate ? (
                // Filled while on, so the mode shows by more than its pressed state.
                <Button variant={selecting ? "default" : "outline"} aria-pressed={selecting} onClick={toggleSelecting}>
                  <ListChecksIcon data-icon="inline-start" aria-hidden="true" />
                  {tPlots("select.toggle")}
                </Button>
              ) : null}
              <ViewSwitch
                view={view}
                mapOff={!hasMap}
                noMap={published.data === null}
                onPick={pickView}
                setUpHref={canSetUpMap ? siteHref(siteId, "map") : null}
              />
            </div>
          }
        />
        {selecting ? (
          <div className="flex flex-col gap-3">
            <p className="text-base text-muted-foreground">{tPlots("select.help")}</p>
            {canAllocate ? (
              <PickTools
                plots={plots.data?.plots ?? []}
                shownIds={shown.map((tile) => tile.id)}
                onPick={pickMany}
                lasso={view === "map" && map ? { on: lassoOn, onToggle: () => setLassoOn((on) => !on) } : null}
              />
            ) : null}
            {selectSummary ? (
              <Alert variant="success" role="status">
                <CircleCheckIcon aria-hidden="true" />
                <AlertDescription>{selectSummary}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-col gap-3 border-t pt-4 lg:flex-row lg:items-end lg:justify-between">
          {/* On phones only the statuses the site has, so the map stays near the top of the screen. */}
          <StatusLegend counts={loading || failed ? undefined : counts} compact />
          {!loading && !failed && tiles.length > 0 ? (
            <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-3">
              {view === "list" ? <ListSortSelect sort={sort} onChange={setSort} disabled={loading || failed} /> : null}
              <p className="text-sm text-muted-foreground tabular-nums">
                {t("board.shown", { shown: shown.length, total: tiles.length })}
              </p>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col">
          {/* Always in the page, so a notice that appears is announced. */}
          <div role="status">
            {link?.found === false ? (
              <p className="mb-3 text-base text-heading">{tPlots("search.noPlot", { number: link.number })}</p>
            ) : view === "map" && noPlot ? (
              <p className="mb-3 text-base text-heading">{tPlots("search.noPlot", { number: searched })}</p>
            ) : view === "map" && exactOffMap ? (
              <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-base text-heading">
                {tPlots("search.notOnMap", { number: exactOffMap.number })}
                <Button variant="outline" size="sm" onClick={() => pickView("list")}>
                  {tPlots("search.showInList")}
                </Button>
              </p>
            ) : null}
          </div>
          {failed ? (
            <Alert variant="destructive">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription className="flex flex-col items-start gap-3">
                {t("board.failed")}
                <Button variant="outline" onClick={retry}>
                  {t("board.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : view === "map" ? (
            <div className="flex flex-col">
              {notOnMap > 0 ? (
                <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
                  {tPlots("map.notOnMapNote", { count: notOnMap })}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setFilters({ ...filters, notOnMap: true });
                      pickView("list");
                    }}
                  >
                    {tPlots("search.showInList")}
                  </Button>
                </p>
              ) : null}
              {published.isError ? (
                <Alert variant="destructive">
                  <CircleAlertIcon aria-hidden="true" />
                  <AlertDescription className="flex flex-col items-start gap-3">
                    {t("board.failed")}
                    <Button variant="outline" onClick={() => void published.refetch()}>
                      {t("board.retry")}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : map && !loading ? (
                <MapErrorBoundary onFail={() => setMapFailed(true)}>
                  <SiteMap
                    map={map}
                    numbers={numbers}
                    statuses={statuses}
                    matches={matches}
                    selectedId={panelOpen ? (selection?.id ?? null) : null}
                    ownHoldId={ownHold?.plot.id ?? null}
                    planImage={
                      showPlan && planHref
                        ? {
                            href: planHref,
                            onLoad: () => setPlanLoaded(planHref),
                            onError: () => {
                              setShowPlanPicked(false);
                              toast.error(tPlots("showPlan.failed"));
                            },
                          }
                        : null
                    }
                    pickedIds={selecting ? pickedPlots : undefined}
                    mineIds={mineIds}
                    onLasso={
                      selecting && lassoOn
                        ? (plotIds) => {
                            if (!pickMany(plotIds)) toast.error(tPlots("select.tooMany"));
                          }
                        : null
                    }
                    onSelect={(plotId) => {
                      if (selecting) {
                        togglePick(plotId);
                        return;
                      }
                      const tile = tiles.find((candidate) => candidate.id === plotId);
                      if (tile) openPlot(tile, "map");
                    }}
                    controls={controls}
                    className={MAP_HEIGHT}
                  />
                </MapErrorBoundary>
              ) : (
                <div className="flex flex-col">
                  <p role="status" className="sr-only">
                    {tPlots("map.loading")}
                  </p>
                  <Skeleton className={cn("rounded-lg", MAP_HEIGHT)} />
                </div>
              )}
            </div>
          ) : (
            <>
              {mapFailed ? (
                <Alert>
                  <CircleAlertIcon aria-hidden="true" />
                  <AlertDescription>{tPlots("map.failed")}</AlertDescription>
                </Alert>
              ) : null}
              {viewer === "broker" && filters.heldByMe ? (
                <BrokerHoldsList holds={[...brokerHolds.values()]} clock={holdClock} />
              ) : null}
              <PlotList
                loading={loading}
                tiles={tiles}
                shown={listed}
                prices={shownPrices}
                selectedId={panelOpen ? (selection?.id ?? null) : null}
                pickedIds={selecting ? pickedPlots : undefined}
                mineIds={mineIds}
                onOpen={(tile) => (selecting ? togglePick(tile.id) : openPlot(tile, "list"))}
                onClearFilters={() => setFilters(NO_FILTERS)}
              />
            </>
          )}
        </div>
        {selecting ? (
          <SelectBar
            siteId={siteId}
            picked={tiles
              .filter((tile) => pickedPlots.has(tile.id))
              .map(({ id, number, status }) => ({ id, number, status }))}
            canSetAside={canSetAside}
            canAllocate={canAllocate}
            onClear={() => setPickedPlots(new Set())}
            onSaved={(summary) => {
              setSelectSummary(summary);
              setPickedPlots(new Set());
            }}
          />
        ) : null}
      </section>

      {selected ? (
        <BoardPlotPanel
          // A claim result belongs to one opening: it never shows on another plot, or on this plot
          // opened again after its hold was released. Closing keeps the key, so the panel animates out.
          key={`${selected.id}:${opening}`}
          siteId={siteId}
          tile={selected}
          viewer={viewer}
          ownHoldId={ownHold?.plot.id === selected.id ? ownHold.id : null}
          ownHoldTokenPaid={ownHold?.plot.id === selected.id && ownHold.token !== null}
          allocation={mine.get(selected.id) ?? null}
          brokerHold={brokerHolds.get(selected.id) ?? null}
          plotBrokers={plotBrokers.get(selected.id) ?? []}
          canViewHistory={canViewHistory}
          canViewBookings={canViewBookings}
          canViewHolds={canViewHolds}
          holdClock={holdClock}
          canSetAside={canSetAside}
          canRequestForBuyer={canRequestForBuyer}
          canViewSetAside={canViewSetAside}
          open={panelOpen}
          onOpenChange={setPanelOpen}
          onRelease={openRelease}
          keepFocus={openedBy === "search"}
          announcement={announcement}
          priceList={prices.data?.list}
          // AC-19: on the Map, closing the panel puts focus back on the map (the plan table keeps its own).
          returnFocus={view === "map" && openedBy !== "table" ? () => controls.current?.focus() : undefined}
        />
      ) : null}

      <PlanTableSheet
        siteId={siteId}
        open={tableOpen}
        onOpenChange={setTableOpen}
        onMap={(plotNumber) => drawnByNumber.has(plotNumber.trim().toLowerCase())}
        onPick={(plotNumber) => {
          // AC-12: on a phone the sheet closes; the map flies to the plot and its panel opens.
          const tile = drawnByNumber.get(plotNumber.trim().toLowerCase());
          if (!tile) return;
          if (isPhone()) setTableOpen(false);
          if (view === "map") requestFly(tile.id);
          openPlot(tile, "table");
        }}
      />

      <ReleaseHoldDialog
        siteId={siteId}
        hold={releasing}
        // Spec 0015, AC-8: a broker gives a staff reason too, recorded as chosen.
        mode={viewer === "staff" || viewer === "broker" ? "staff" : "customer"}
        open={releaseOpen}
        onOpenChange={setReleaseOpen}
        onReleased={() => setReleasedHere(releasing?.id ?? null)}
      />
    </div>
  );
}

/**
 * The List: every plot as a tile (spec 0005's status board, AC-17), in `sort_order` or the chosen price
 * order, each with the price it shows (spec 0010, AC-9, AC-10).
 */
function PlotList({
  loading,
  tiles,
  shown,
  prices,
  selectedId,
  pickedIds,
  mineIds,
  onOpen,
  onClearFilters,
}: {
  loading: boolean;
  tiles: readonly BoardTile[];
  shown: readonly BoardTile[];
  prices: ReadonlyMap<string, bigint>;
  selectedId: string | null;
  /** Spec 0014: in Select mode, the picked plots; each tile then toggles its pick. */
  pickedIds: ReadonlySet<string> | undefined;
  /** Spec 0015, AC-7: a broker's own live allocated plots, marked "Yours". */
  mineIds: ReadonlySet<string> | undefined;
  onOpen: (tile: BoardTile) => void;
  onClearFilters: () => void;
}) {
  const t = useTranslations("booking");

  if (loading) return <BoardSkeleton />;
  if (tiles.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LandPlotIcon />
          </EmptyMedia>
          <EmptyTitle>
            <h3>{t("board.emptyTitle")}</h3>
          </EmptyTitle>
          <EmptyDescription>{t("board.emptyDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  if (shown.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchXIcon />
          </EmptyMedia>
          <EmptyTitle>
            <h3>{t("board.noMatchTitle")}</h3>
          </EmptyTitle>
          <EmptyDescription>{t("board.noMatchDescription")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={onClearFilters}>
            {t("board.clearFilters")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <ul aria-labelledby="board-plots" className="grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-2">
      {shown.map((tile) => (
        <li key={tile.id} className="flex">
          <PlotTile
            number={tile.number}
            status={tile.status}
            areaSqFt={tile.areaSqft}
            pricePaise={prices.get(tile.id)}
            selected={tile.id === selectedId}
            picked={pickedIds ? pickedIds.has(tile.id) : undefined}
            mine={mineIds?.has(tile.id)}
            onSelect={() => onOpen(tile)}
            className="w-full"
          />
        </li>
      ))}
    </ul>
  );
}

function BoardSkeleton() {
  const t = useTranslations("booking");
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-2">
      <p role="status" className="sr-only">
        {t("board.loading")}
      </p>
      {Array.from({ length: 24 }, (_, index) => (
        <Skeleton key={index} className="h-16 rounded-lg" />
      ))}
    </div>
  );
}

/** The plot panel for the selected plot, with the actions the viewer's role allows (AC-17). */
function BoardPlotPanel({
  siteId,
  tile,
  viewer,
  ownHoldId,
  ownHoldTokenPaid,
  allocation,
  brokerHold,
  plotBrokers,
  canViewHistory,
  canViewBookings,
  canViewHolds,
  holdClock,
  canSetAside,
  canRequestForBuyer,
  canViewSetAside,
  open,
  onOpenChange,
  onRelease,
  keepFocus,
  returnFocus,
  announcement,
  priceList,
}: {
  siteId: string;
  tile: BoardTile;
  viewer: BoardViewer;
  ownHoldId: string | null;
  /** Spec 0016, AC-7: the customer's own hold here has a token, so only the counter releases it. */
  ownHoldTokenPaid: boolean;
  /** Spec 0015: the broker viewer's own live allocation on this plot, else null. */
  allocation: OwnAllocation | null;
  /** Spec 0015: the broker viewer's active hold on this plot, else null. */
  brokerHold: BrokerHold | null;
  /** Spec 0015, AC-13: the plot's live brokers, for admins and staff; empty for everyone else. */
  plotBrokers: readonly PlotBroker[];
  canViewHistory: boolean;
  canViewBookings: boolean;
  /** Spec 0016, AC-13: admins, staff, and land owners read a held plot's time left. */
  canViewHolds: boolean;
  /** Postgres's clock as the viewer's own hold list reported it. */
  holdClock: ServerClock | null;
  canSetAside: boolean;
  canRequestForBuyer: boolean;
  canViewSetAside: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRelease: (hold: ReleasableHold) => void;
  keepFocus: boolean;
  returnFocus: (() => void) | undefined;
  /** AC-9: what the open plot's last change says, in a polite live region inside the panel. */
  announcement: string;
  /** Spec 0010, AC-9: the list in force, which prices the plot in the panel. */
  priceList: CurrentList;
}) {
  const t = useTranslations("booking");
  const tPlots = useTranslations("plots");
  const copyId = useId();
  // The address the browser refused to copy, shown selected for copying by hand (AC-11).
  const [manualCopy, setManualCopy] = useState<string | null>(null);
  const copyLink = async () => {
    const address = plotLinkOf(window.location.origin, siteId, tile.number);
    try {
      await navigator.clipboard.writeText(address);
      toast(tPlots("link.copied"));
    } catch {
      setManualCopy(address);
    }
  };
  // Spec 0014: the set aside and request dialogs open over the panel, like the copy link dialog.
  const [setAsideOpen, setSetAsideOpen] = useState(false);
  const [setAsideCurrent, setSetAsideCurrent] = useState<SetAsideDetail | null>(null);
  const [makeAvailableOpen, setMakeAvailableOpen] = useState(false);
  const [closing, setClosing] = useState(0);
  const [requestOpen, setRequestOpen] = useState(false);
  const [brokerHoldOpen, setBrokerHoldOpen] = useState(false);
  const customer = useCustomerPlotActions({
    siteId,
    tile,
    ownHoldId,
    ownHoldTokenPaid,
    onRelease,
    enabled: viewer === "customer",
    onRequest: () => setRequestOpen(true),
    clock: holdClock,
  });
  const staff = useStaffPlotActions({
    siteId,
    tile,
    enabled: viewer === "staff",
    onRelease,
    canSetAside,
    onSetAside: (current) => {
      setSetAsideCurrent(current);
      setSetAsideOpen(true);
    },
    onMakeAvailable: (openRequests) => {
      setClosing(openRequests);
      setMakeAvailableOpen(true);
    },
  });
  const broker = useBrokerPlotActions({
    tile,
    allocation,
    hold: brokerHold,
    clock: holdClock,
    enabled: viewer === "broker",
    onHold: () => setBrokerHoldOpen(true),
    onRelease,
  });
  const sender = useSenderRequestActions({
    siteId,
    tile,
    enabled: canRequestForBuyer,
    onRequest: () => setRequestOpen(true),
  });
  // Spec 0014, AC-5: land owners and accountants see why a plot is set aside; staff see it through their own actions.
  const readsSetAside = viewer === "readonly" && canViewSetAside && isSetAside(tile.status);
  const readOnlyDetail = useSetAsideDetail(siteId, tile, readsSetAside);
  // Spec 0016, AC-13: land owners read a held plot's buyer and time left; staff see it through their own actions. Read
  // only by roles that may, since a refused read would replace the page.
  const readsHold = viewer === "readonly" && canViewHolds && tile.status === "held";
  const trpc = useTRPC();
  const readOnlyHold = useQuery({
    ...trpc.holds.listActive.queryOptions({ siteId, plotId: tile.id }),
    enabled: readsHold,
  });
  const readHold = readsHold ? readOnlyHold.data?.holds[0] : undefined;
  const history = canViewHistory ? (
    <Link href={`/sites/${siteId}/history/plot/${tile.id}` as Route} className={buttonVariants({ variant: "ghost" })}>
      <HistoryIcon data-icon="inline-start" aria-hidden="true" />
      {t("panel.history")}
    </Link>
  ) : null;

  const forViewer =
    viewer === "customer"
      ? customer
      : viewer === "staff"
        ? staff
        : viewer === "broker"
          ? broker
          : { content: null, actions: null };
  // Spec 0014: staff and brokers also see the requests they sent on this plot, and send more.
  const content = (
    <>
      {forViewer.content}
      <PlotBrokers brokers={plotBrokers} />
      {readsSetAside ? <SetAsideFacts detail={readOnlyDetail.detail} pending={readOnlyDetail.pending} /> : null}
      {readHold && readOnlyHold.data ? (
        <HeldSummary hold={readHold} clock={{ now: readOnlyHold.data.now, receivedAt: readOnlyHold.dataUpdatedAt }} />
      ) : null}
      {sender.content}
    </>
  );
  const actions = (
    <>
      {forViewer.actions}
      {sender.actions}
    </>
  );

  return (
    <>
      <PlotActionPanel
        open={open}
        onOpenChange={onOpenChange}
        plot={tile}
        keepFocus={keepFocus}
        returnFocus={returnFocus}
        actions={
          <>
            {/* History and Copy link share a row: side by side on phones, on the left from 768px. */}
            <div className="flex gap-2 md:mr-auto max-md:*:flex-1">
              {history}
              <Button variant="ghost" onClick={() => void copyLink()}>
                <LinkIcon data-icon="inline-start" aria-hidden="true" />
                {tPlots("link.copy")}
              </Button>
            </div>
            {actions}
          </>
        }
      >
        <PlotPrice plot={tile} status={tile.status} list={priceList} />
        <PlotSalePrice siteId={siteId} tile={tile} enabled={canViewBookings} />
        {content}
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </PlotActionPanel>

      <SetAsideDialog
        siteId={siteId}
        plots={[tile]}
        current={setAsideCurrent}
        details={setAsideCurrent ? [setAsideCurrent] : []}
        open={setAsideOpen}
        onOpenChange={setSetAsideOpen}
      />
      <MakeAvailableDialog
        siteId={siteId}
        plots={[tile]}
        openRequests={closing}
        open={makeAvailableOpen}
        onOpenChange={setMakeAvailableOpen}
      />
      <RequestDialog
        siteId={siteId}
        plot={tile}
        open={requestOpen}
        onOpenChange={setRequestOpen}
        forBuyer={canRequestForBuyer}
      />
      <BrokerHoldDialog siteId={siteId} plot={tile} open={brokerHoldOpen} onOpenChange={setBrokerHoldOpen} />

      <Dialog open={manualCopy !== null} onOpenChange={(next) => (next ? undefined : setManualCopy(null))}>
        <DialogContent closeLabel={t("panel.close")}>
          <DialogHeader>
            <DialogTitle>{tPlots("link.manualTitle")}</DialogTitle>
            <DialogDescription>{tPlots("link.manualDescription")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor={copyId}>{tPlots("link.manualLabel", { number: tile.number })}</Label>
            <Input id={copyId} readOnly value={manualCopy ?? ""} onFocus={(event) => event.currentTarget.select()} />
          </div>
          <DialogFooter>
            <DialogClose render={<Button />}>{tPlots("link.done")}</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
