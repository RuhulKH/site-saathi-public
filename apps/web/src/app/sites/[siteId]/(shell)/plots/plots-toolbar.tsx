"use client";

import type { Facing } from "@site-saathi/api/modules/maps/doc";
import { Button } from "@site-saathi/ui/components/button";
import { FieldError } from "@site-saathi/ui/components/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@site-saathi/ui/components/input-group";
import { Label } from "@site-saathi/ui/components/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import { ToggleGroup, ToggleGroupItem } from "@site-saathi/ui/components/toggle-group";
import { cn } from "@site-saathi/ui/lib/utils";
import { LayoutGridIcon, MapIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";

import { StatusSwatch } from "@/components/domain/status-badge";
import { FACING_MESSAGE_KEYS } from "@/i18n/booking-keys";

import {
  activeFilterCount,
  countByStatus,
  filterGroupOf,
  isListSort,
  LIST_SORTS,
  NO_BROKER,
  NO_FILTERS,
  priceLimitsCrossed,
  sizeOptionsOf,
  STATUS_FILTERS,
  type BoardFilters,
  type BoardTile,
  type ListSort,
  type StatusFilter,
} from "./board-filters";
import { LakhInput } from "./lakh-input";
import { isPlotsView, type PlotsView } from "./plots-view";

const FILTER_KEYS = {
  available: "board.filters.available",
  held: "board.filters.held",
  booked: "board.filters.booked",
  other: "board.filters.other",
} as const satisfies Record<StatusFilter, string>;

/** The on/off feature filters (spec 0009, AC-7): off means any. */
const FEATURES = [
  { key: "corner", label: "filters.corner" },
  { key: "mainRoad", label: "filters.mainRoad" },
  { key: "gardenFacing", label: "filters.gardenFacing" },
] as const satisfies readonly { key: keyof BoardFilters; label: string }[];

const ANY_FACING = "any";

/** N, NE, E, … in compass order, from the words map (no schema code in this bundle). */
const FACINGS = Object.keys(FACING_MESSAGE_KEYS) as Facing[];

/** A broker in the Broker filter, with their live plot count (spec 0015, AC-13). */
export type BrokerOption = { id: string; name: string | null; livePlots: number };

/** The broker viewer's own filters (spec 0015, AC-7, AC-8). */
const YOURS = [
  { key: "mine", label: "filters.myPlots" },
  { key: "heldByMe", label: "filters.heldByMe" },
] as const satisfies readonly { key: keyof BoardFilters; label: string }[];

const EVERY_BROKER = "every";

type FilterProps = {
  filters: BoardFilters;
  onChange: (next: BoardFilters) => void;
  counts: ReturnType<typeof countByStatus>;
  sizes: ReturnType<typeof sizeOptionsOf>;
  disabled: boolean;
  /** Spec 0015, AC-13: the site's brokers, for the Broker filter (admins and staff); null shows no filter. */
  brokers?: readonly BrokerOption[] | null;
  /** Spec 0015, AC-7, AC-8: a broker's My plots and Held by me. */
  brokerViewer?: boolean;
};

/**
 * Plots' toolbar (spec 0009, "Toolbar"): search, the Map | List switch, and the filters, inline from
 * 768px and behind a Filters button on phones, which counts the filters that are on (AC-7).
 */
export function PlotsToolbar({ viewSwitch, ...props }: FilterProps & { viewSwitch: React.ReactNode }) {
  const t = useTranslations("booking");
  const tPlots = useTranslations("plots");
  const id = useId();
  const [sheetOpen, setSheetOpen] = useState(false);
  const { filters, onChange, disabled } = props;
  const active = activeFilterCount(filters);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="flex items-end gap-2 md:gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-2 md:w-72 md:flex-none">
            <Label htmlFor={`${id}-search`}>{t("board.searchLabel")}</Label>
            <InputGroup>
              <InputGroupAddon>
                <SearchIcon aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                id={`${id}-search`}
                type="search"
                inputMode="text"
                autoComplete="off"
                placeholder={t("board.searchPlaceholder")}
                value={filters.query}
                disabled={disabled}
                onChange={(event) => onChange({ ...filters, query: event.target.value })}
              />
            </InputGroup>
          </div>
          <Button
            variant="outline"
            className="md:hidden"
            disabled={disabled}
            aria-label={active > 0 ? tPlots("filters.buttonCount", { count: active }) : undefined}
            onClick={() => setSheetOpen(true)}
          >
            <SlidersHorizontalIcon data-icon="inline-start" aria-hidden="true" />
            {tPlots("filters.button")}
            {/* The space keeps the visible text "Filters 1", inside the name (AC-19, label in name). */}
            {active > 0 ? (
              <>
                {" "}
                <span
                  aria-hidden="true"
                  className="flex size-6 items-center justify-center rounded-full bg-primary text-sm text-primary-foreground tabular-nums"
                >
                  {active}
                </span>
              </>
            ) : null}
          </Button>
          <div className="hidden md:contents">
            <FilterControls {...props} part="selects" />
          </div>
        </div>
        {viewSwitch}
      </div>

      <div className="hidden md:block">
        <FilterControls {...props} part="toggles" />
      </div>

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent side="bottom" closeLabel={t("panel.close")}>
          <SheetHeader>
            <SheetTitle>{tPlots("filters.title")}</SheetTitle>
            <SheetDescription>{tPlots("filters.description")}</SheetDescription>
          </SheetHeader>
          <SheetBody>
            <FilterControls {...props} part="all" />
          </SheetBody>
          <SheetFooter>
            <Button variant="ghost" onClick={() => onChange({ ...NO_FILTERS, query: filters.query })}>
              {tPlots("filters.clear")}
            </Button>
            <Button onClick={() => setSheetOpen(false)}>{tPlots("filters.done")}</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/**
 * Status chips, size, facing, the feature toggles, and the price limits (spec 0010, AC-10); all of
 * them apply together (AND). From 768px the selects sit beside the search and the rest in one row
 * under it; the phone's sheet stacks all.
 */
function FilterControls({
  filters,
  onChange,
  counts,
  sizes,
  disabled,
  brokers = null,
  brokerViewer = false,
  part,
}: FilterProps & { part: "selects" | "toggles" | "all" }) {
  const stacked = part === "all";
  const selects = part !== "toggles";
  const toggles = part !== "selects";
  const t = useTranslations("booking");
  const tPlots = useTranslations("plots");
  const tAllocations = useTranslations("allocations");
  const id = useId();
  const brokerLabel = (value: string | null) => {
    if (value === EVERY_BROKER || value === null) return tAllocations("filters.everyBroker");
    if (value === NO_BROKER) return tAllocations("filters.noBroker");
    const broker = brokers?.find((option) => option.id === value);
    return broker
      ? tAllocations("filters.brokerOption", { name: broker.name ?? "", count: broker.livePlots })
      : tAllocations("filters.everyBroker");
  };
  const groupCount = (filter: StatusFilter) =>
    Object.entries(counts).reduce(
      (sum, [status, count]) => (filterGroupOf(status as BoardTile["status"]) === filter ? sum + count : sum),
      0,
    );

  const toggle = (filter: StatusFilter) => {
    const statuses = new Set(filters.statuses);
    if (statuses.has(filter)) statuses.delete(filter);
    else statuses.add(filter);
    onChange({ ...filters, statuses });
  };
  const chip = (pressed: boolean) =>
    cn("px-3.5", pressed && "border-primary bg-accent text-accent-foreground hover:bg-accent");
  const crossed = priceLimitsCrossed(filters);
  const priceDescribedBy = crossed ? `${id}-price-hint ${id}-price-error` : `${id}-price-hint`;

  return (
    <div
      className={cn(
        "flex flex-col gap-4",
        part === "selects" && "md:contents",
        // Tops aligned, so the price hint and its error hang below without moving the chips.
        part === "toggles" && "md:flex-row md:flex-wrap md:items-start md:gap-x-6",
      )}
    >
      {toggles ? (
        <div role="group" aria-labelledby={`${id}-status`} className="flex flex-col gap-2">
          <span id={`${id}-status`} className="text-sm font-semibold text-heading">
            {t("board.statusFilter")}
          </span>
          <div className="flex flex-wrap gap-2">
            {STATUS_FILTERS.map((filter) => {
              const pressed = filters.statuses.has(filter);
              return (
                <Button
                  key={filter}
                  variant="outline"
                  aria-pressed={pressed}
                  disabled={disabled}
                  onClick={() => toggle(filter)}
                  className={chip(pressed)}
                >
                  {filter === "other" ? null : <StatusSwatch status={filter} className="size-5 text-xs" />}
                  {t(FILTER_KEYS[filter])}
                  <span className="text-sm font-medium text-muted-foreground tabular-nums">{groupCount(filter)}</span>
                </Button>
              );
            })}
            {filters.notOnMap ? (
              <Button
                variant="outline"
                aria-pressed
                aria-describedby={`${id}-not-on-map`}
                disabled={disabled}
                onClick={() => onChange({ ...filters, notOnMap: false })}
                className={chip(true)}
              >
                {tPlots("filters.notOnMap")}
                <XIcon aria-hidden="true" />
                <span id={`${id}-not-on-map`} hidden>
                  {tPlots("filters.removeNotOnMap")}
                </span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {selects && sizes.length > 1 ? (
        <div className="flex flex-col gap-2">
          <Label id={`${id}-size-label`} htmlFor={`${id}-size`}>
            {t("board.sizeLabel")}
          </Label>
          <Select
            value={filters.size}
            onValueChange={(value) => onChange({ ...filters, size: (value as string | null) ?? null })}
            disabled={disabled}
          >
            <SelectTrigger
              id={`${id}-size`}
              aria-labelledby={`${id}-size-label`}
              className={cn("w-full", !stacked && "md:w-44")}
            >
              <SelectValue>
                {(value: string | null) => {
                  const size = sizes.find((option) => option.key === value);
                  return size ? t("plotSize", { width: size.widthFt, depth: size.depthFt }) : t("board.allSizes");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={null}>{t("board.allSizes")}</SelectItem>
              {sizes.map((size) => (
                <SelectItem key={size.key} value={size.key}>
                  {t("plotSize", { width: size.widthFt, depth: size.depthFt })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {selects ? (
        <div className="flex flex-col gap-2">
          <Label id={`${id}-facing-label`} htmlFor={`${id}-facing`}>
            {tPlots("filters.facing")}
          </Label>
          <Select
            value={filters.facing ?? ANY_FACING}
            onValueChange={(value) =>
              onChange({ ...filters, facing: FACINGS.find((facing) => facing === value) ?? null })
            }
            disabled={disabled}
          >
            <SelectTrigger
              id={`${id}-facing`}
              aria-labelledby={`${id}-facing-label`}
              className={cn("w-full", !stacked && "md:w-44")}
            >
              <SelectValue>
                {(value: string) =>
                  value === ANY_FACING ? tPlots("filters.anyFacing") : t(FACING_MESSAGE_KEYS[value as Facing])
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY_FACING}>{tPlots("filters.anyFacing")}</SelectItem>
              {FACINGS.map((facing) => (
                <SelectItem key={facing} value={facing}>
                  {t(FACING_MESSAGE_KEYS[facing])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {selects && brokers ? (
        <div className="flex flex-col gap-2">
          <Label id={`${id}-broker-label`} htmlFor={`${id}-broker`}>
            {tAllocations("filters.broker")}
          </Label>
          <Select
            value={filters.broker ?? EVERY_BROKER}
            onValueChange={(value) =>
              onChange({ ...filters, broker: value === EVERY_BROKER || value === null ? null : (value as string) })
            }
            disabled={disabled}
          >
            <SelectTrigger
              id={`${id}-broker`}
              aria-labelledby={`${id}-broker-label`}
              className={cn("w-full", !stacked && "md:w-52")}
            >
              <SelectValue>{brokerLabel}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EVERY_BROKER}>{tAllocations("filters.everyBroker")}</SelectItem>
              <SelectItem value={NO_BROKER}>{tAllocations("filters.noBroker")}</SelectItem>
              {brokers.map((broker) => (
                <SelectItem key={broker.id} value={broker.id}>
                  {tAllocations("filters.brokerOption", { name: broker.name ?? "", count: broker.livePlots })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {toggles && brokerViewer ? (
        <div role="group" aria-labelledby={`${id}-yours`} className="flex flex-col gap-2">
          <span id={`${id}-yours`} className="text-sm font-semibold text-heading">
            {tAllocations("filters.yours")}
          </span>
          <div className="flex flex-wrap gap-2">
            {YOURS.map(({ key, label }) => (
              <Button
                key={key}
                variant="outline"
                aria-pressed={filters[key]}
                disabled={disabled}
                onClick={() => onChange({ ...filters, [key]: !filters[key] })}
                className={chip(filters[key])}
              >
                {tAllocations(label)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {toggles ? (
        <div role="group" aria-labelledby={`${id}-features`} className="flex flex-col gap-2">
          <span id={`${id}-features`} className="text-sm font-semibold text-heading">
            {tPlots("filters.features")}
          </span>
          <div className="flex flex-wrap gap-2">
            {FEATURES.map(({ key, label }) => (
              <Button
                key={key}
                variant="outline"
                aria-pressed={filters[key]}
                disabled={disabled}
                onClick={() => onChange({ ...filters, [key]: !filters[key] })}
                className={chip(filters[key])}
              >
                {tPlots(label)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {toggles ? (
        <div role="group" aria-labelledby={`${id}-price`} className="flex flex-col gap-2">
          <span id={`${id}-price`} className="text-sm font-semibold text-heading">
            {tPlots("filters.price")}
          </span>
          {/* Stacked in the phone's sheet, a two column grid lines the inputs up under each other. */}
          <div
            className={cn(
              "items-center gap-x-3 gap-y-2",
              stacked ? "grid grid-cols-[auto_minmax(0,1fr)]" : "flex flex-wrap",
            )}
          >
            {(
              [
                { key: "priceMinLakh", label: "filters.priceMin" },
                { key: "priceMaxLakh", label: "filters.priceMax" },
              ] as const
            ).map(({ key, label }) => (
              <div key={key} className={stacked ? "contents" : "flex items-center gap-2"}>
                <Label htmlFor={`${id}-${key}`} className="font-medium">
                  {tPlots(label)}
                </Label>
                <LakhInput
                  id={`${id}-${key}`}
                  value={filters[key]}
                  onValueChange={(lakh) => onChange({ ...filters, [key]: lakh })}
                  unit={tPlots("filters.lakh")}
                  disabled={disabled}
                  aria-invalid={crossed || undefined}
                  aria-describedby={priceDescribedBy}
                  className={stacked ? "max-w-48" : "w-40"}
                />
              </div>
            ))}
          </div>
          <p id={`${id}-price-hint`} className="text-sm text-muted-foreground">
            {tPlots("filters.priceHint")}
          </p>
          {crossed ? <FieldError id={`${id}-price-error`}>{tPlots("filters.priceOrder")}</FieldError> : null}
        </div>
      ) : null}
    </div>
  );
}

const SORT_KEYS = {
  plot_order: "sort.plotOrder",
  price_low_high: "sort.priceLowHigh",
  price_high_low: "sort.priceHighLow",
} as const satisfies Record<ListSort, string>;

/** The List's order (spec 0010, AC-10): plot order, or by price either way; the Map has no order. */
export function ListSortSelect({
  sort,
  onChange,
  disabled,
}: {
  sort: ListSort;
  onChange: (sort: ListSort) => void;
  disabled: boolean;
}) {
  const t = useTranslations("plots");
  const id = useId();
  const labelOf = (value: ListSort) => t(SORT_KEYS[value]);

  return (
    <div className="flex items-center gap-2">
      <Label id={`${id}-label`} htmlFor={id}>
        {t("sort.label")}
      </Label>
      <Select
        value={sort}
        onValueChange={(value) => (isListSort(value) ? onChange(value) : undefined)}
        disabled={disabled}
      >
        <SelectTrigger id={id} aria-labelledby={`${id}-label`} className="w-52">
          <SelectValue>{labelOf}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {LIST_SORTS.map((option) => (
            <SelectItem key={option} value={option}>
              {labelOf(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Map | List (AC-2). With no published map the Map is off and says why. */
export function ViewSwitch({
  view,
  mapOff,
  noMap,
  onPick,
  setUpHref,
}: {
  view: PlotsView;
  /** No published map, or the map failed to draw. */
  mapOff: boolean;
  /** The site has no published map yet. */
  noMap: boolean;
  onPick: (view: PlotsView) => void;
  /** Map setup, for `site.edit` holders. */
  setUpHref: Route | null;
}) {
  const t = useTranslations("plots");
  const noteId = useId();

  return (
    <div className="flex flex-col items-start gap-2 md:items-end">
      <ToggleGroup
        aria-label={t("views.label")}
        value={[view]}
        onValueChange={([next]) => {
          if (isPlotsView(next) && next !== view) onPick(next);
        }}
      >
        <ToggleGroupItem value="map" disabled={mapOff} aria-describedby={noMap ? noteId : undefined}>
          <MapIcon aria-hidden="true" />
          {t("views.map")}
        </ToggleGroupItem>
        <ToggleGroupItem value="list">
          <LayoutGridIcon aria-hidden="true" />
          {t("views.list")}
        </ToggleGroupItem>
      </ToggleGroup>
      {noMap ? (
        <p id={noteId} className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {t("views.noMap")}
          {setUpHref ? (
            <Link href={setUpHref} className="font-semibold text-primary underline underline-offset-4">
              {t("views.setUpMap")}
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
