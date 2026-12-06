"use client";

import { parsePastedRows } from "@site-saathi/api/modules/maps/plan-table";
import { Button } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Field, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@site-saathi/ui/components/table";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useEditor } from "./store";

/** Rows the preview lists before it says how many more there are. */
const PREVIEW_ROWS = 6;

/**
 * Pastes plan table rows (spec 0008, AC-16): one per line, the number then the area, separated by a tab, a comma,
 * or spaces. The preview shows what will be added; a line that does not read refuses the whole paste and names its
 * line. Added rows have no box on the plan picture, and the paste is one undo step.
 */
export function PasteRowsDialog({ existingRows, onClose }: { existingRows: number; onClose: () => void }) {
  const t = useTranslations("mapEditor.pasteRows");
  const tTable = useTranslations("mapEditor.table");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const id = useId();
  const pasteRows = useEditor((state) => state.pasteRows);
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);

  const result = parsePastedRows(text, existingRows);
  const problem = !result.ok
    ? result.problem === "lines"
      ? t("linesInvalid", { count: result.lines.length, lines: result.lines.slice(0, 10).join(", ") })
      : result.problem === "too_many"
        ? t("tooMany", { room: result.room })
        : t("empty")
    : null;
  // An empty box is not an error until Add rows is pressed; a line that does not read is one at once.
  const shownProblem = !result.ok && (result.problem !== "empty" || tried) ? problem : null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent closeLabel={tCommon("close")} className="sm:max-w-lg">
        <form
          noValidate
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            setTried(true);
            if (!result.ok) return;
            pasteRows(result.rows);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <Field data-invalid={shownProblem ? true : undefined}>
            <FieldLabel htmlFor={`${id}-rows`}>{t("label")}</FieldLabel>
            <Textarea
              id={`${id}-rows`}
              value={text}
              rows={8}
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-sm"
              onChange={(event) => setText(event.target.value)}
              aria-invalid={shownProblem ? true : undefined}
              aria-describedby={shownProblem ? `${id}-problem` : result.ok ? `${id}-ready` : undefined}
            />
            <FieldError id={`${id}-problem`}>{shownProblem}</FieldError>
          </Field>
          {result.ok ? (
            <section aria-labelledby={`${id}-ready`} className="flex flex-col gap-2">
              <p id={`${id}-ready`} role="status" className="text-sm font-medium text-heading">
                {t("ready", { count: result.rows.length })}
              </p>
              <Table className="text-sm">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="px-2">{tTable("number")}</TableHead>
                    <TableHead className="px-2 text-right">{tTable("area")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.rows.slice(0, PREVIEW_ROWS).map((row, index) => (
                    // Pasted rows have no id yet; their line order is their name here.
                    <TableRow key={`${index}:${row.number}`}>
                      <TableCell className="px-2 font-semibold text-heading">{row.number}</TableCell>
                      <TableCell className="px-2 text-right tabular-nums">
                        {row.areaSqft === null
                          ? t("noArea")
                          : format.number(row.areaSqft, { maximumFractionDigits: 2 })}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {result.rows.length > PREVIEW_ROWS ? (
                <p className="text-sm text-muted-foreground">
                  {t("more", { count: result.rows.length - PREVIEW_ROWS })}
                </p>
              ) : null}
            </section>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={!result.ok && result.problem !== "empty"}>
              {t("apply")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
