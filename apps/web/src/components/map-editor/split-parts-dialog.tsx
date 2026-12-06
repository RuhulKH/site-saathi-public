"use client";

import { SPLIT_MAX } from "@site-saathi/api/modules/maps/rules";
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

/** Split into N (AC-5): how many equal parts the selected four sided shape becomes. */
export function SplitPartsDialog() {
  const tCommon = useTranslations("common");
  const open = useEditor((state) => state.splitPartsOpen);
  const setSplitPartsOpen = useEditor((state) => state.setSplitPartsOpen);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && setSplitPartsOpen(false)}>
      <DialogContent closeLabel={tCommon("close")}>{open ? <SplitPartsForm /> : null}</DialogContent>
    </Dialog>
  );
}

function SplitPartsForm() {
  const t = useTranslations("mapEditor.splitParts");
  const id = useId();
  const splitSelectionInto = useEditor((state) => state.splitSelectionInto);
  const setSplitPartsOpen = useEditor((state) => state.setSplitPartsOpen);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const parts = Number(text.trim());
        if (!Number.isInteger(parts) || parts < 2 || parts > SPLIT_MAX) return setError(t("partsInvalid"));
        if (splitSelectionInto(parts)) setSplitPartsOpen(false);
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${id}-parts`} required>
          {t("parts")}
        </FieldLabel>
        <Input
          id={`${id}-parts`}
          value={text}
          autoFocus
          autoComplete="off"
          inputMode="numeric"
          className="w-32"
          onChange={(event) => setText(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        />
        <FieldDescription id={`${id}-hint`}>{t("partsHint")}</FieldDescription>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => setSplitPartsOpen(false)}>
          {t("cancel")}
        </Button>
        <Button type="submit">{t("apply")}</Button>
      </DialogFooter>
    </form>
  );
}
