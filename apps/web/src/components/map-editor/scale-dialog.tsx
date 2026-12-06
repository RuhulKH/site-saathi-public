"use client";

import type { Pt } from "@site-saathi/api/modules/maps/doc";
import { parseFeet } from "@site-saathi/api/modules/maps/lengths";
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
import { useId, useState } from "react";

import { useEditor } from "./store";

/** After a line is drawn with the scale tool: its length as printed, in feet and inches (AC-7). */
export function ScaleDialog() {
  const tCommon = useTranslations("common");
  const pending = useEditor((state) => state.pendingScale);
  const setPendingScale = useEditor((state) => state.setPendingScale);

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && setPendingScale(null)}>
      <DialogContent closeLabel={tCommon("close")}>{pending ? <ScaleForm line={pending} /> : null}</DialogContent>
    </Dialog>
  );
}

function ScaleForm({ line }: { line: { a: Pt; b: Pt } }) {
  const t = useTranslations("mapEditor.scale");
  const id = useId();
  const setScaleLine = useEditor((state) => state.setScaleLine);
  const setPendingScale = useEditor((state) => state.setPendingScale);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const lengthFt = parseFeet(text);
        if (lengthFt === null) return setError(t("lengthInvalid"));
        // A scale drawn with the tool is a reviewed one (spec 0008, AC-5).
        setScaleLine({ ...line, lengthFt: Math.round(lengthFt * 10_000) / 10_000, needsReview: false });
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${id}-length`} required>
          {t("length")}
        </FieldLabel>
        <Input
          id={`${id}-length`}
          value={text}
          autoFocus
          autoComplete="off"
          inputMode="decimal"
          className="w-48"
          onChange={(event) => setText(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        />
        <FieldDescription id={`${id}-hint`}>{t("lengthHint")}</FieldDescription>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => setPendingScale(null)}>
          {t("cancel")}
        </Button>
        <Button type="submit">{t("apply")}</Button>
      </DialogFooter>
    </form>
  );
}
