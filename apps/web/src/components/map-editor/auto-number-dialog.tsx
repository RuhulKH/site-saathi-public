"use client";

import { isPlotShape } from "@site-saathi/api/modules/maps/doc";
import { parseRange, pickRow } from "@site-saathi/api/modules/maps/numbering";
import { Button } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useState } from "react";

import { RANGE_PROBLEM_MESSAGE_KEYS } from "@/i18n/map-keys";

import { useEditor, useEditorStore } from "./store";

/** Once the first and last plots of a row are chosen (AC-9): the range, a preview, and Apply. */
export function AutoNumberDialog() {
  const tCommon = useTranslations("common");
  const rowPick = useEditor((state) => state.rowPick);
  const closeRowPick = useEditor((state) => state.closeRowPick);
  const lastId = rowPick?.lastId ?? null;

  return (
    <Dialog open={lastId !== null} onOpenChange={(open) => !open && closeRowPick()}>
      <DialogContent closeLabel={tCommon("close")}>
        {rowPick && lastId ? (
          <AutoNumberForm key={`${rowPick.firstId}:${lastId}`} firstId={rowPick.firstId} lastId={lastId} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AutoNumberForm({ firstId, lastId }: { firstId: string; lastId: string }) {
  const t = useTranslations("mapEditor.autoNumber");
  const tEditor = useTranslations("mapEditor");
  const id = useId();
  const store = useEditorStore();
  const shapes = useEditor((state) => state.doc.shapes);
  const applyNumbers = useEditor((state) => state.applyNumbers);
  const closeRowPick = useEditor((state) => state.closeRowPick);
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const plots = useMemo(() => shapes.filter(isPlotShape), [shapes]);
  const row = useMemo(() => pickRow(plots, firstId, lastId), [plots, firstId, lastId]);
  const parsed = text.trim() === "" ? null : parseRange(text);
  const numbers = parsed?.ok ? parsed.numbers : null;
  const matches = numbers !== null && numbers.length === row.length;
  const problem =
    parsed === null
      ? submitted
        ? tEditor(RANGE_PROBLEM_MESSAGE_KEYS.format)
        : null
      : !parsed.ok
        ? submitted
          ? tEditor(RANGE_PROBLEM_MESSAGE_KEYS[parsed.problem])
          : null
        : matches
          ? null
          : t("mismatch", { plots: row.length, numbers: parsed.numbers.length });
  const previewKey = matches ? numbers.join("\n") : "";

  // The row is selected while the dialog is open, so the plan shows which plots were found; it stays
  // selected after Apply, ready for their sizes.
  useEffect(() => {
    store.getState().select(row);
  }, [store, row]);
  // New numbers show on the canvas while they match the row.
  useEffect(() => {
    const next = previewKey === "" ? [] : previewKey.split("\n");
    store
      .getState()
      .setNumberPreview(
        next.length > 0 ? Object.fromEntries(row.map((shapeId, index) => [shapeId, next[index]!])) : null,
      );
    return () => store.getState().setNumberPreview(null);
  }, [store, row, previewKey]);

  const byId = new Map(plots.map((plot) => [plot.id, plot]));

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (!matches) return;
        applyNumbers(row.map((shapeId, index) => [shapeId, numbers[index]!] as const));
        closeRowPick();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <p className="text-sm font-semibold text-heading" role="status">
        {t("found", { count: row.length })}
      </p>
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor={`${id}-range`} required>
          {t("range")}
        </FieldLabel>
        <Input
          id={`${id}-range`}
          value={text}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          className="w-64"
          onChange={(event) => setText(event.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-hint ${id}-error` : `${id}-hint`}
        />
        <FieldDescription id={`${id}-hint`}>{t("rangeHint")}</FieldDescription>
        <FieldError id={`${id}-error`}>{problem}</FieldError>
      </Field>
      {matches ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-heading">{t("previewTitle")}</h3>
          <ol className="max-h-48 overflow-y-auto rounded-lg border bg-muted px-4 py-2 text-sm tabular-nums">
            {row.map((shapeId, index) => (
              <li key={shapeId} className="py-0.5">
                {t("previewRow", { from: byId.get(shapeId)?.plot.number ?? t("unnumbered"), to: numbers[index]! })}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={closeRowPick}>
          {t("cancel")}
        </Button>
        <Button type="submit">{t("apply")}</Button>
      </DialogFooter>
    </form>
  );
}
