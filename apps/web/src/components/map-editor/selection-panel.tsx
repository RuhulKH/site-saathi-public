"use client";

import {
  FACINGS,
  isPlotShape,
  MAX_ROAD_WIDTH_M,
  MAX_TAGS,
  PLOT_NUMBER_PATTERN,
  SHAPE_KINDS,
  TAG_MAX,
  type Facing,
  type Label,
  type PlotDetails,
  type PlotShape,
  type Shape,
  type ShapeKind,
} from "@site-saathi/api/modules/maps/doc";
import { measureOutline, plotArea, scaleFromLine } from "@site-saathi/api/modules/maps/geometry";
import { formatFeet, parseFeet } from "@site-saathi/api/modules/maps/lengths";
import { LABEL_MAX } from "@site-saathi/api/modules/maps/rules";
import { formatArea } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Field, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { Columns3Icon, CombineIcon, MousePointerClickIcon, RulerIcon, ScanEyeIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useMemo } from "react";

import { FACING_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { SHAPE_KIND_MESSAGE_KEYS } from "@/i18n/map-keys";

import { CommitField } from "./commit-field";
import { useEditor } from "./store";

/** The value every item shares, or `mixed` when they differ. */
function shared<T, V>(items: readonly T[], pick: (item: T) => V): V | "mixed" {
  const first = pick(items[0]!);
  return items.every((item) => pick(item) === first) ? first : "mixed";
}

/** The Selection tab (AC-6 to AC-8): kind and label for any shape, every plot field, and text labels. */
export function SelectionPanel() {
  const t = useTranslations("mapEditor.selection");
  const shapes = useEditor((state) => state.doc.shapes);
  const labels = useEditor((state) => state.doc.labels);
  const selection = useEditor((state) => state.selection);

  const { selectedShapes, selectedLabels } = useMemo(() => {
    const shapesById = new Map(shapes.map((shape) => [shape.id, shape]));
    const labelsById = new Map(labels.map((entry) => [entry.id, entry]));
    return {
      selectedShapes: selection.flatMap((id) => shapesById.get(id) ?? []),
      selectedLabels: selection.flatMap((id) => labelsById.get(id) ?? []),
    };
  }, [shapes, labels, selection]);

  if (selectedShapes.length === 0 && selectedLabels.length === 0) {
    return (
      <Empty className="border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MousePointerClickIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("emptyDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  // Keyed by the selection, so a new selection starts with fresh fields.
  const key = selection.join(",");
  return selectedShapes.length > 0 ? (
    <ShapeFields key={key} shapes={selectedShapes} />
  ) : (
    <TextFields key={key} labels={selectedLabels} />
  );
}

function ShapeFields({ shapes }: { shapes: Shape[] }) {
  const t = useTranslations("mapEditor.selection");
  const tEditor = useTranslations("mapEditor");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const setKind = useEditor((state) => state.setKind);
  const setShapeLabel = useEditor((state) => state.setShapeLabel);
  const setSplitPartsOpen = useEditor((state) => state.setSplitPartsOpen);
  const mergeSelection = useEditor((state) => state.mergeSelection);
  const deleteSelection = useEditor((state) => state.deleteSelection);
  const markReviewed = useEditor((state) => state.markReviewed);

  const ids = shapes.map((shape) => shape.id);
  const kind = shared(shapes, (shape) => shape.kind);
  const plots = shapes.filter(isPlotShape);
  const allPlots = plots.length === shapes.length;
  const noPlots = plots.length === 0;
  const label = shared(shapes, (shape) => shape.label);
  const unreviewed = shapes.filter((shape) => shape.needsReview);

  return (
    <div className="flex flex-col gap-5 p-5">
      <p className="text-sm font-semibold text-heading" role="status">
        {allPlots ? t("count", { count: plots.length }) : t("shapesCount", { count: shapes.length })}
      </p>
      {unreviewed.length > 0 ? (
        <Alert variant="warning">
          <ScanEyeIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("reviewNote", { count: unreviewed.length })}
            <Button
              variant="outline"
              size="sm"
              disabled={readOnly}
              onClick={() => markReviewed(unreviewed.map((shape) => shape.id))}
            >
              {t("markReviewed")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${id}-kind`}>{t("kind")}</FieldLabel>
          <Select
            value={kind === "mixed" ? null : kind}
            onValueChange={(value) => value && setKind(ids, value as ShapeKind)}
            disabled={readOnly}
          >
            <SelectTrigger id={`${id}-kind`} className="w-full">
              <SelectValue>
                {(value: ShapeKind | null) => (value ? tEditor(SHAPE_KIND_MESSAGE_KEYS[value]) : t("mixed"))}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {SHAPE_KINDS.map((option) => (
                <SelectItem key={option} value={option}>
                  {tEditor(SHAPE_KIND_MESSAGE_KEYS[option])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        {allPlots ? <PlotFields plots={plots} /> : null}
        {noPlots ? (
          <CommitField
            label={t("shapeLabel")}
            hint={t("shapeLabelHint")}
            value={label === "mixed" ? "" : (label ?? "")}
            placeholder={label === "mixed" ? t("mixed") : undefined}
            disabled={readOnly}
            commit={(text) => {
              const value = text.trim();
              if (value.length > LABEL_MAX) return t("labelInvalid");
              setShapeLabel(ids, value === "" ? null : value);
              return null;
            }}
          />
        ) : null}
      </FieldGroup>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={readOnly || shapes.length !== 1} onClick={() => setSplitPartsOpen(true)}>
          <Columns3Icon aria-hidden="true" />
          {t("splitParts")}
        </Button>
        <Button variant="outline" disabled={readOnly || shapes.length < 2} onClick={mergeSelection}>
          <CombineIcon aria-hidden="true" />
          {t("merge")}
        </Button>
        <Button variant="outline" disabled={readOnly} onClick={deleteSelection}>
          <Trash2Icon aria-hidden="true" />
          {allPlots ? t("delete", { count: plots.length }) : t("deleteShapes", { count: shapes.length })}
        </Button>
      </div>
    </div>
  );
}

/** A checkbox that shows Mixed (indeterminate) when the selected plots differ, and sets all of them. */
function FlagField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean | "mixed";
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={value === true}
        indeterminate={value === "mixed"}
        disabled={disabled}
        onCheckedChange={(checked) => onChange(checked === true)}
      />
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
    </Field>
  );
}

function PlotFields({ plots }: { plots: PlotShape[] }) {
  const t = useTranslations("mapEditor.selection");
  const tBooking = useTranslations("booking");
  const tCommon = useTranslations("common");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const updatePlots = useEditor((state) => state.updatePlots);
  const applyMeasured = useEditor((state) => state.applyMeasured);
  const feetPerPixel = useEditor((state) => scaleFromLine(state.doc.scaleLine));

  const ids = plots.map((shape) => shape.id);
  const single = plots.length === 1 ? plots[0]! : null;
  const pick = <V,>(read: (plot: PlotDetails) => V) => shared(plots, (shape) => read(shape.plot));
  const width = pick((plot) => plot.widthFt);
  const depth = pick((plot) => plot.depthFt);
  const typedArea = pick((plot) => (plot.areaSource === "typed" ? plot.areaSqft : null));
  const area = pick((plot) => plotArea(plot));
  const facing = pick((plot) => plot.facing);
  const roadWidth = pick((plot) => plot.roadWidthM);
  const tags = pick((plot) => plot.tags.join(", "));
  const measured = plots.map((shape) => measureOutline(shape.points, feetPerPixel));
  const measuredSize = shared(measured, (value) =>
    value ? t("measuredSize", { width: formatFeet(value.widthFt), depth: formatFeet(value.depthFt) }) : null,
  );
  const measuredArea = shared(measured, (value) => value?.areaSqft ?? null);

  const sizeText = (value: number | null | "mixed") => (value === "mixed" || value === null ? "" : formatFeet(value));
  const mixedPlaceholder = (value: unknown) => (value === "mixed" ? t("mixed") : undefined);
  const commitSize = (key: "widthFt" | "depthFt") => (text: string) => {
    if (text.trim() === "") {
      updatePlots(ids, { [key]: null });
      return null;
    }
    const feet = parseFeet(text);
    if (feet === null) return t("sizeInvalid");
    updatePlots(ids, { [key]: Math.round(feet * 100) / 100 });
    return null;
  };

  return (
    <>
      {single ? (
        <CommitField
          label={t("number")}
          hint={t("numberHint")}
          value={single.plot.number ?? ""}
          disabled={readOnly}
          commit={(text) => {
            const number = text.trim();
            if (number !== "" && !PLOT_NUMBER_PATTERN.test(number)) return t("numberInvalid");
            updatePlots(ids, { number: number === "" ? null : number });
            return null;
          }}
        />
      ) : null}
      <div className="grid grid-cols-2 gap-4">
        <CommitField
          label={t("width")}
          value={sizeText(width)}
          placeholder={mixedPlaceholder(width)}
          disabled={readOnly}
          inputMode="decimal"
          commit={commitSize("widthFt")}
        />
        <CommitField
          label={t("depth")}
          value={sizeText(depth)}
          placeholder={mixedPlaceholder(depth)}
          disabled={readOnly}
          inputMode="decimal"
          commit={commitSize("depthFt")}
        />
      </div>
      <p className="-mt-3 text-sm text-muted-foreground">{t("sizeHint")}</p>

      <div className="flex flex-col gap-1 rounded-lg border px-4 py-3">
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <RulerIcon aria-hidden="true" className="size-4" />
          {t("measured")}
        </span>
        {feetPerPixel === null ? (
          <span className="text-sm text-heading">{t("measuredNoScale")}</span>
        ) : (
          <>
            <span className="font-semibold text-heading tabular-nums">
              {measuredSize === "mixed" ? t("mixed") : measuredSize}
              {measuredArea !== "mixed" && measuredArea !== null
                ? ` · ${formatArea(measuredArea, tCommon("units.sqFt"))}`
                : null}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="mt-2 self-start"
              disabled={readOnly}
              onClick={() => applyMeasured(ids)}
            >
              {t("useMeasured")}
            </Button>
          </>
        )}
      </div>

      <div className="flex flex-col gap-1 rounded-lg bg-muted px-4 py-3">
        <span className="text-sm text-muted-foreground">{t("area")}</span>
        <span className="text-lg font-semibold text-heading tabular-nums">
          {area === "mixed" ? t("mixed") : area === null ? t("areaNotSet") : formatArea(area, tCommon("units.sqFt"))}
        </span>
        <span className="text-sm text-muted-foreground">{t("areaHint")}</span>
      </div>

      <CommitField
        label={t("typedArea")}
        value={typedArea === "mixed" || typedArea === null ? "" : String(typedArea)}
        placeholder={mixedPlaceholder(typedArea)}
        disabled={readOnly}
        inputMode="decimal"
        commit={(text) => {
          if (text.trim() === "") {
            updatePlots(ids, { areaSqft: null, areaSource: "dims" });
            return null;
          }
          const value = Number(text.replace(/,/g, ""));
          if (!Number.isFinite(value) || value <= 0) return t("typedAreaInvalid");
          updatePlots(ids, { areaSqft: Math.round(value * 100) / 100, areaSource: "typed" });
          return null;
        }}
      />

      <Field>
        <FieldLabel htmlFor={`${id}-facing`}>{t("facing")}</FieldLabel>
        <Select
          value={facing === "mixed" ? "mixed" : facing}
          onValueChange={(value) => value !== "mixed" && updatePlots(ids, { facing: (value as Facing | null) ?? null })}
          disabled={readOnly}
        >
          <SelectTrigger id={`${id}-facing`} className="w-full">
            <SelectValue>
              {(value: Facing | "mixed" | null) =>
                value === "mixed" ? t("mixed") : value ? tBooking(FACING_MESSAGE_KEYS[value]) : t("facingNone")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={null}>{t("facingNone")}</SelectItem>
            {FACINGS.map((option) => (
              <SelectItem key={option} value={option}>
                {tBooking(FACING_MESSAGE_KEYS[option])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <CommitField
        label={t("roadWidth")}
        value={roadWidth === "mixed" || roadWidth === null ? "" : String(roadWidth)}
        placeholder={mixedPlaceholder(roadWidth)}
        disabled={readOnly}
        inputMode="decimal"
        commit={(text) => {
          if (text.trim() === "") {
            updatePlots(ids, { roadWidthM: null });
            return null;
          }
          const value = Number(text);
          if (!Number.isFinite(value) || value <= 0 || value > MAX_ROAD_WIDTH_M) return t("roadWidthInvalid");
          updatePlots(ids, { roadWidthM: Math.round(value * 100) / 100 });
          return null;
        }}
      />

      <div className="flex flex-col gap-1">
        <FlagField
          label={t("corner")}
          value={pick((plot) => plot.isCorner)}
          disabled={readOnly}
          onChange={(isCorner) => updatePlots(ids, { isCorner })}
        />
        <FlagField
          label={t("gardenFacing")}
          value={pick((plot) => plot.gardenFacing)}
          disabled={readOnly}
          onChange={(gardenFacing) => updatePlots(ids, { gardenFacing })}
        />
        <FlagField
          label={t("mainRoad")}
          value={pick((plot) => plot.mainRoad)}
          disabled={readOnly}
          onChange={(mainRoad) => updatePlots(ids, { mainRoad })}
        />
      </div>

      <CommitField
        label={t("tags")}
        hint={t("tagsHint")}
        value={tags === "mixed" ? "" : tags}
        placeholder={mixedPlaceholder(tags)}
        disabled={readOnly}
        commit={(text) => {
          const list = [
            ...new Set(
              text
                .split(",")
                .map((tag) => tag.trim())
                .filter(Boolean),
            ),
          ];
          if (list.length > MAX_TAGS || list.some((tag) => tag.length > TAG_MAX)) return t("tagsInvalid");
          updatePlots(ids, { tags: list });
          return null;
        }}
      />
    </>
  );
}

/** Free text labels (AC-6): words, size, and turn for one label; any number can be deleted together. */
function TextFields({ labels }: { labels: Label[] }) {
  const t = useTranslations("mapEditor.selection");
  const readOnly = useEditor((state) => state.readOnly);
  const updateLabel = useEditor((state) => state.updateLabel);
  const deleteSelection = useEditor((state) => state.deleteSelection);
  const single = labels.length === 1 ? labels[0]! : null;

  return (
    <div className="flex flex-col gap-5 p-5">
      <p className="text-sm font-semibold text-heading" role="status">
        {single ? t("textTitle") : t("textsCount", { count: labels.length })}
      </p>
      {single ? (
        <FieldGroup>
          <CommitField
            label={t("text")}
            value={single.text}
            disabled={readOnly}
            commit={(text) => {
              const value = text.trim();
              if (value === "" || value.length > LABEL_MAX) return t("labelInvalid");
              updateLabel(single.id, { text: value });
              return null;
            }}
          />
          <div className="grid grid-cols-2 gap-4">
            <CommitField
              label={t("textSize")}
              value={String(single.sizePx)}
              disabled={readOnly}
              inputMode="decimal"
              commit={(text) => {
                const value = Number(text);
                if (!Number.isFinite(value) || value <= 0 || value > 2000) return t("textSizeInvalid");
                updateLabel(single.id, { sizePx: Math.round(value * 100) / 100 });
                return null;
              }}
            />
            <CommitField
              label={t("textRotation")}
              hint={t("textRotationHint")}
              value={String(single.rotationDeg)}
              disabled={readOnly}
              inputMode="decimal"
              commit={(text) => {
                const value = Number(text);
                if (!Number.isFinite(value) || value < -360 || value > 360) return t("textRotationInvalid");
                updateLabel(single.id, { rotationDeg: Math.round(value * 100) / 100 });
                return null;
              }}
            />
          </div>
        </FieldGroup>
      ) : null}
      <Button variant="outline" className="self-start" disabled={readOnly} onClick={deleteSelection}>
        <Trash2Icon aria-hidden="true" />
        {t("deleteTexts", { count: labels.length })}
      </Button>
    </div>
  );
}
