"use client";

import { scaleFromLine } from "@site-saathi/api/modules/maps/geometry";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Separator } from "@site-saathi/ui/components/separator";
import { Spinner } from "@site-saathi/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@site-saathi/ui/components/tooltip";
import { cn } from "@site-saathi/ui/lib/utils";
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  CircleDotIcon,
  Columns3Icon,
  CombineIcon,
  CompassIcon,
  EyeIcon,
  HandIcon,
  KeyboardIcon,
  ListOrderedIcon,
  LockIcon,
  type LucideIcon,
  MaximizeIcon,
  MinusIcon,
  MousePointer2Icon,
  NavigationIcon,
  PentagonIcon,
  PlusIcon,
  Redo2Icon,
  RulerIcon,
  SaveIcon,
  ScissorsIcon,
  SquareIcon,
  TypeIcon,
  Undo2Icon,
} from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, type RefObject } from "react";

import type { CanvasControls } from "./ol-canvas";
import { useEditor, useEditorStore, type EditorActions, type Tool } from "./store";

type EditorKey = Parameters<ReturnType<typeof useTranslations<"mapEditor">>>[0];

type TopBarProps = {
  siteName: string;
  version: number;
  mapHref: Route;
  errorCount: number;
  onSave: () => void;
  onValidate: () => void;
  onPublish: () => void;
};

/** Site, version, save state, lock holder, Validate, and Publish (AC-19). */
export function TopBar({ siteName, version, mapHref, errorCount, onSave, onValidate, onPublish }: TopBarProps) {
  const t = useTranslations("mapEditor");
  const dirty = useEditor((state) => state.doc !== state.savedDoc);
  const saving = useEditor((state) => state.saving);
  const readOnly = useEditor((state) => state.readOnly);

  return (
    <header className="flex h-16 shrink-0 items-center gap-4 border-b bg-card px-3">
      <Link href={mapHref} aria-label={t("back")} className={buttonVariants({ variant: "ghost", size: "icon" })}>
        <ArrowLeftIcon aria-hidden="true" />
      </Link>
      <div className="flex min-w-0 items-center gap-3">
        <h1 className="truncate text-lg font-bold text-heading">{siteName}</h1>
        <Badge variant="secondary">{t("topBar.version", { version })}</Badge>
      </div>

      <div className="ml-2 flex items-center gap-4 text-sm" aria-live="polite">
        <span
          className={cn("flex items-center gap-1.5 font-medium", dirty ? "text-warning-text" : "text-success-text")}
        >
          {saving ? (
            <Spinner className="size-4" />
          ) : dirty ? (
            <CircleDotIcon aria-hidden="true" className="size-4" />
          ) : (
            <CircleCheckIcon aria-hidden="true" className="size-4" />
          )}
          {saving ? t("topBar.saving") : dirty ? t("topBar.unsaved") : t("topBar.saved")}
        </span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          {readOnly ? (
            <EyeIcon aria-hidden="true" className="size-4" />
          ) : (
            <LockIcon aria-hidden="true" className="size-4" />
          )}
          {readOnly ? t("topBar.readOnly") : t("topBar.lockYou")}
        </span>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" onClick={onSave} disabled={readOnly || !dirty} loading={saving}>
          {!saving ? <SaveIcon aria-hidden="true" /> : null}
          {t("topBar.save")}
        </Button>
        <Button variant="outline" onClick={onValidate}>
          {t("topBar.validate")}
          {errorCount > 0 ? <Badge variant="destructive">{errorCount}</Badge> : null}
        </Button>
        <Button onClick={onPublish} disabled={readOnly || errorCount > 0}>
          {t("topBar.publish")}
        </Button>
      </div>
    </header>
  );
}

/** A rail entry: a canvas tool, or a command that acts on the selection at once. */
export type RailId = Tool | "splitParts" | "merge";

/** The tools down the left with their single key shortcuts (AC-23), in rail order. */
export const RAIL = [
  { id: "select", key: "V", icon: MousePointer2Icon, label: "tools.select" },
  { id: "rectangle", key: "R", icon: SquareIcon, label: "tools.rectangle" },
  { id: "polygon", key: "P", icon: PentagonIcon, label: "tools.polygon" },
  { id: "splitLine", key: "L", icon: ScissorsIcon, label: "tools.splitLine" },
  { id: "splitParts", key: "N", icon: Columns3Icon, label: "tools.splitParts" },
  { id: "merge", key: "M", icon: CombineIcon, label: "tools.merge" },
  { id: "autoNumber", key: "A", icon: ListOrderedIcon, label: "tools.autoNumber" },
  { id: "scale", key: "S", icon: RulerIcon, label: "tools.scale" },
  { id: "label", key: "T", icon: TypeIcon, label: "tools.text" },
  { id: "north", key: "O", icon: CompassIcon, label: "tools.north" },
  { id: "pan", key: "H", icon: HandIcon, label: "tools.pan" },
] as const satisfies readonly { id: RailId; key: string; icon: LucideIcon; label: EditorKey }[];

/** What a read only editor still allows: looking around. */
export const READ_ONLY_TOOLS: readonly RailId[] = ["select", "pan"];

/** Runs a rail entry: picks the tool, or runs the command on the selection. */
export function runRailEntry(id: RailId, state: EditorActions) {
  if (id === "splitParts") state.setSplitPartsOpen(true);
  else if (id === "merge") state.mergeSelection();
  else if (id === "autoNumber") state.startAutoNumber();
  else state.setTool(id);
}

function RailButton({
  label,
  pressed,
  disabled,
  onClick,
  icon: Icon,
}: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: LucideIcon;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={pressed ? "default" : "ghost"}
            size="icon-sm"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <Icon aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The tools down the left, then undo, redo, and the shortcut help. */
export function ToolRail({ onHelp }: { onHelp: () => void }) {
  const t = useTranslations("mapEditor");
  const tool = useEditor((state) => state.tool);
  const readOnly = useEditor((state) => state.readOnly);
  const canUndo = useEditor((state) => state.past.length > 0);
  const canRedo = useEditor((state) => state.future.length > 0);
  const store = useEditorStore();
  const undo = useEditor((state) => state.undo);
  const redo = useEditor((state) => state.redo);

  return (
    <nav
      aria-label={t("tools.label")}
      className="flex w-16 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r bg-card py-3"
    >
      {RAIL.map((entry) => (
        <RailButton
          key={entry.id}
          label={t("tools.withKey", { tool: t(entry.label), key: entry.key })}
          icon={entry.icon}
          pressed={entry.id === "splitParts" || entry.id === "merge" ? undefined : tool === entry.id}
          disabled={readOnly && !READ_ONLY_TOOLS.includes(entry.id)}
          onClick={() => runRailEntry(entry.id, store.getState())}
        />
      ))}
      <Separator className="my-1.5 w-8" />
      <RailButton label={t("tools.undo")} icon={Undo2Icon} disabled={readOnly || !canUndo} onClick={undo} />
      <RailButton label={t("tools.redo")} icon={Redo2Icon} disabled={readOnly || !canRedo} onClick={redo} />
      <Separator className="my-1.5 w-8" />
      <RailButton label={t("tools.help")} icon={KeyboardIcon} onClick={onHelp} />
    </nav>
  );
}

const HINT_KEYS = {
  select: "canvas.hints.select",
  rectangle: "canvas.hints.rectangle",
  polygon: "canvas.hints.polygon",
  splitLine: "canvas.hints.splitLine",
  autoNumber: "canvas.hints.autoNumber",
  scale: "canvas.hints.scale",
  label: "canvas.hints.text",
  north: "canvas.hints.north",
  pan: "canvas.hints.pan",
} as const satisfies Record<Tool, EditorKey>;

/** What floats over the canvas: the tool's hint, the scale, north, the plan's opacity, and zoom. */
export function CanvasOverlay({
  controls,
  sourcePages,
}: {
  controls: RefObject<CanvasControls | null>;
  sourcePages: number | null;
}) {
  const t = useTranslations("mapEditor");
  const id = useId();
  const tool = useEditor((state) => state.tool);
  const firstPicked = useEditor((state) => state.rowPick !== null);
  const opacity = useEditor((state) => state.opacity);
  const setOpacity = useEditor((state) => state.setOpacity);
  const scale = useEditor((state) => scaleFromLine(state.doc.scaleLine));
  const northDeg = useEditor((state) => state.doc.northDeg);
  const percent = Math.round(opacity * 100);

  return (
    <>
      {sourcePages && sourcePages > 1 ? (
        <p className="pointer-events-none absolute top-3 left-3 rounded-lg border bg-card px-3 py-1.5 text-sm text-heading shadow-card">
          {t("canvas.pages", { count: sourcePages })}
        </p>
      ) : null}
      {northDeg !== null ? (
        <div
          role="img"
          aria-label={t("canvas.northValue", { degrees: northDeg })}
          className="pointer-events-none absolute top-3 right-3 flex flex-col items-center gap-0.5 rounded-lg border bg-card px-2 py-1.5 shadow-card"
        >
          <NavigationIcon
            aria-hidden="true"
            className="size-6 fill-primary text-primary"
            style={{ transform: `rotate(${northDeg - 45}deg)` }}
          />
          <span aria-hidden="true" className="text-xs font-bold text-heading">
            {t("canvas.north")}
          </span>
        </div>
      ) : null}
      <div className="pointer-events-none absolute bottom-3 left-3 flex max-w-md flex-col gap-1 rounded-lg border bg-card px-3 py-2 shadow-card">
        <p className="text-sm text-heading">
          {t(tool === "autoNumber" && firstPicked ? "canvas.hints.autoNumberLast" : HINT_KEYS[tool])}
        </p>
        <p className="text-sm text-muted-foreground tabular-nums">
          {scale === null ? t("scale.none") : t("scale.readout", { feet: Math.round(scale * 100 * 100) / 100 })}
        </p>
      </div>
      <div className="absolute right-3 bottom-3 flex items-center gap-3 rounded-lg border bg-card px-3 py-1.5 shadow-card">
        <label htmlFor={`${id}-opacity`} className="text-sm text-heading">
          {t("tools.opacity")}
        </label>
        <input
          id={`${id}-opacity`}
          type="range"
          min={0}
          max={100}
          step={5}
          value={percent}
          onChange={(event) => setOpacity(Number(event.target.value) / 100)}
          aria-valuetext={t("tools.opacityValue", { percent })}
          className="focus-ring h-hit w-28 accent-primary"
        />
        <span className="w-10 text-sm text-muted-foreground tabular-nums">{t("tools.opacityValue", { percent })}</span>
        <Separator orientation="vertical" className="h-8" />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("tools.zoomOut")}
          onClick={() => controls.current?.zoomOut()}
        >
          <MinusIcon aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("tools.zoomIn")}
          onClick={() => controls.current?.zoomIn()}
        >
          <PlusIcon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={t("tools.fit")} onClick={() => controls.current?.fit()}>
          <MaximizeIcon aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}
