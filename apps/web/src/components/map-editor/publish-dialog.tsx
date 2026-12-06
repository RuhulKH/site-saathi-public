"use client";

import { runChecks, type CheckContext } from "@site-saathi/api/modules/maps/checks";
import { countPlotWrites } from "@site-saathi/api/modules/maps/publish-plan";
import { ACK_REASON_MIN } from "@site-saathi/api/modules/maps/rules";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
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
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";

import { useIssueText } from "./checks-panel";
import { useEditor } from "./store";

type PublishDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  version: number;
  firstPublish: boolean;
  /** The canvas and the live plots, as the Checks tab uses them. */
  context: CheckContext;
  /** Reasons typed so far, by check id; they stay while the editor is open. */
  reasons: Record<string, string>;
  onReasonsChange: (reasons: Record<string, string>) => void;
  publishing: boolean;
  failure: string | null;
  onConfirm: (acknowledgements: { checkId: string; reason: string }[]) => void;
};

/**
 * Publish (AC-12, AC-13): the checks run again on the current document and the live plots; every warning
 * needs a reason; the dialog says how many plots are created, changed, and removed, notes the site's
 * first map, and shows why a publish was refused. Saving the latest changes comes first.
 */
export function PublishDialog(props: PublishDialogProps) {
  const tCommon = useTranslations("common");
  const { open, onOpenChange, publishing } = props;

  return (
    <Dialog open={open} onOpenChange={(next) => !publishing && onOpenChange(next)}>
      <DialogContent closeLabel={tCommon("close")} className="md:max-w-xl">
        {open ? <PublishForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function PublishForm({
  onOpenChange,
  version,
  firstPublish,
  context,
  reasons,
  onReasonsChange,
  publishing,
  failure,
  onConfirm,
}: PublishDialogProps) {
  const t = useTranslations("mapEditor.publish");
  const id = useId();
  const issueText = useIssueText();
  const doc = useEditor((state) => state.doc);
  const dirty = useEditor((state) => state.doc !== state.savedDoc);
  const [submitted, setSubmitted] = useState(false);

  const report = useMemo(() => runChecks(doc, context), [doc, context]);
  const counts = useMemo(
    () => (report.errors.length === 0 && context.plots !== null ? countPlotWrites(doc, context.plots) : null),
    [doc, context.plots, report.errors.length],
  );
  const short = report.warnings.filter((warning) => (reasons[warning.checkId] ?? "").trim().length < ACK_REASON_MIN);
  const blocked = report.errors.length > 0;

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (blocked || short.length > 0) return;
        onConfirm(
          report.warnings.map((warning) => ({ checkId: warning.checkId, reason: reasons[warning.checkId]!.trim() })),
        );
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("title", { version })}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>

      {blocked ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{t("blocked", { count: report.errors.length })}</AlertDescription>
        </Alert>
      ) : (
        <section aria-labelledby={`${id}-counts`} className="flex flex-col gap-2">
          <h3 id={`${id}-counts`} className="text-sm font-semibold text-heading">
            {t("countsTitle")}
          </h3>
          {counts === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("countsLoading")}
            </p>
          ) : (
            <ul className="grid grid-cols-3 gap-2 text-center">
              {(
                [
                  ["created", counts.created],
                  ["updated", counts.updated],
                  ["removed", counts.removed],
                ] as const
              ).map(([key, count]) => (
                <li key={key} className="flex flex-col rounded-lg bg-muted px-3 py-2">
                  <span className="text-xl font-bold text-heading tabular-nums">{count}</span>
                  <span className="text-sm text-muted-foreground">{t(key, { count })}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {firstPublish || dirty ? (
        <Alert variant="info">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>
            {[firstPublish ? t("firstPublish") : null, dirty ? t("saveFirst") : null].filter(Boolean).join(" ")}
          </AlertDescription>
        </Alert>
      ) : null}

      {!blocked && report.warnings.length > 0 ? (
        <section aria-labelledby={`${id}-warnings`} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 id={`${id}-warnings`} className="flex items-center gap-2 text-sm font-semibold text-warning-text">
              <TriangleAlertIcon aria-hidden="true" className="size-4" />
              {t("warningsTitle", { count: report.warnings.length })}
            </h3>
            <p className="text-sm text-muted-foreground">{t("warningsHint")}</p>
          </div>
          {report.warnings.map((warning, index) => {
            const value = reasons[warning.checkId] ?? "";
            const invalid = submitted && value.trim().length < ACK_REASON_MIN;
            const field = `${id}-reason-${index}`;
            return (
              <Field key={warning.checkId} data-invalid={invalid ? true : undefined}>
                <FieldDescription id={`${field}-issue`} className="text-heading">
                  {issueText(warning)}
                </FieldDescription>
                <FieldLabel htmlFor={field} required>
                  {t("reason")}
                </FieldLabel>
                <Input
                  id={field}
                  value={value}
                  autoComplete="off"
                  maxLength={500}
                  onChange={(event) => onReasonsChange({ ...reasons, [warning.checkId]: event.target.value })}
                  aria-invalid={invalid ? true : undefined}
                  aria-describedby={invalid ? `${field}-issue ${field}-error` : `${field}-issue`}
                />
                <FieldError id={`${field}-error`}>
                  {invalid ? t("reasonInvalid", { count: ACK_REASON_MIN }) : null}
                </FieldError>
              </Field>
            );
          })}
        </section>
      ) : null}

      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={publishing}>
          {t("cancel")}
        </Button>
        <Button type="submit" loading={publishing} disabled={blocked}>
          {publishing ? t("publishing") : t("confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
