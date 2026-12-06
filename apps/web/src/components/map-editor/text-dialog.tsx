"use client";

import { LABEL_MAX } from "@site-saathi/api/modules/maps/rules";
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

/** After a click with the text tool: the words of a free text label (AC-6). */
export function TextDialog() {
  const tCommon = useTranslations("common");
  const pending = useEditor((state) => state.pendingLabel);
  const setPendingLabel = useEditor((state) => state.setPendingLabel);

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && setPendingLabel(null)}>
      <DialogContent closeLabel={tCommon("close")}>{pending ? <TextForm /> : null}</DialogContent>
    </Dialog>
  );
}

function TextForm() {
  const t = useTranslations("mapEditor.text");
  const id = useId();
  const addLabel = useEditor((state) => state.addLabel);
  const setPendingLabel = useEditor((state) => state.setPendingLabel);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (value === "" || value.length > LABEL_MAX) return setError(t("invalid"));
        addLabel(value);
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${id}-text`} required>
          {t("text")}
        </FieldLabel>
        <Input
          id={`${id}-text`}
          value={text}
          autoFocus
          autoComplete="off"
          maxLength={LABEL_MAX}
          onChange={(event) => setText(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        />
        <FieldDescription id={`${id}-hint`}>{t("hint")}</FieldDescription>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => setPendingLabel(null)}>
          {t("cancel")}
        </Button>
        <Button type="submit">{t("apply")}</Button>
      </DialogFooter>
    </form>
  );
}
