"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@site-saathi/ui/components/dialog";
import { useTranslations } from "next-intl";

import { RAIL, type RailId } from "./editor-chrome";

type ShortcutsKey = Parameters<ReturnType<typeof useTranslations<"mapEditor.shortcuts">>>[0];

const TOOL_ITEMS = {
  select: "items.select",
  rectangle: "items.rectangle",
  polygon: "items.polygon",
  splitLine: "items.splitLine",
  splitParts: "items.splitParts",
  merge: "items.merge",
  autoNumber: "items.autoNumber",
  scale: "items.scale",
  label: "items.text",
  north: "items.north",
  pan: "items.pan",
} as const satisfies Record<RailId, ShortcutsKey>;

const EDITING: readonly (readonly [ShortcutsKey, ShortcutsKey])[] = [
  ["keys.enter", "items.finish"],
  ["keys.escape", "items.cancel"],
  ["keys.shift", "items.angle"],
  ["keys.shiftClick", "items.add"],
  ["keys.ctrlDrag", "items.box"],
  ["keys.altClick", "items.removeCorner"],
  ["keys.arrows", "items.nudge"],
  ["keys.shiftArrows", "items.nudgeFar"],
  ["keys.delete", "items.delete"],
  ["keys.undo", "items.undo"],
  ["keys.redo", "items.redo"],
  ["keys.save", "items.save"],
  ["keys.previous", "items.reviewPrevious"],
  ["keys.next", "items.reviewNext"],
];

const VIEW: readonly (readonly [ShortcutsKey, ShortcutsKey])[] = [["keys.spaceDrag", "items.spacePan"]];

function ShortcutList({ title, rows }: { title: string; rows: readonly (readonly [string, string])[] }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-heading">{title}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([keys, action]) => (
          <div key={keys} className="contents">
            <dt>
              <kbd className="rounded-md border bg-muted px-1.5 py-0.5 font-mono text-xs whitespace-nowrap text-heading">
                {keys}
              </kbd>
            </dt>
            <dd className="text-foreground">{action}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Every shortcut in one place (AC-23), opened with `?` or the keyboard button on the rail. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("mapEditor.shortcuts");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("close")} className="md:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-2">
          <ShortcutList
            title={t("toolsTitle")}
            rows={[
              ...RAIL.map((entry) => [entry.key, t(TOOL_ITEMS[entry.id])] as const),
              ["?", t("items.help")] as const,
            ]}
          />
          <div className="flex flex-col gap-6">
            <ShortcutList
              title={t("editingTitle")}
              rows={EDITING.map(([keys, action]) => [t(keys), t(action)] as const)}
            />
            <ShortcutList title={t("viewTitle")} rows={VIEW.map(([keys, action]) => [t(keys), t(action)] as const)} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
