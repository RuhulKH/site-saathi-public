"use client";

import {
  APPROVAL_LABEL_MAX,
  APPROVAL_NUMBER_MAX,
  approvalRefusalOf,
  OWN_APPROVALS_MAX,
  type ApprovalDraft,
  type ApprovalKind,
  type ApprovalRefusal,
} from "@site-saathi/api/modules/sites/rules";
import { formatDate } from "@site-saathi/i18n/format";
import { Button } from "@site-saathi/ui/components/button";
import { DateInput } from "@site-saathi/ui/components/date-input";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { APPROVAL_KIND_KEYS, APPROVAL_REFUSAL_KEYS } from "@/i18n/site-profile-keys";
import { useTRPC } from "@/utils/trpc";

import type { EditorProps } from "./details-editor";
import { focusFirst, TextField, useFocusAfterRender, useRefreshProfile, useSaveFailure } from "./edit-fields";
import { EditSurface } from "./edit-surface";
import type { SiteProfile } from "./profile-screen";

type Approval = SiteProfile["approvals"][number];

const FIXED_KINDS = ["rera", "na_order", "layout_approval"] as const;

/** One row of the sheet: a fixed slot (empty until filled) or one of the admin's own approvals. */
type Row = {
  key: string;
  id: string | undefined;
  kind: ApprovalKind;
  label: string;
  number: string;
  issuedOn: string | null;
  expiresOn: string | null;
};

type RowField = "label" | "number" | "issuedOn" | "expiresOn";
type RowErrors = Partial<Record<RowField, string>>;

function rowOf(approval: Approval): Row {
  return {
    key: approval.id,
    id: approval.id,
    kind: approval.kind,
    label: approval.label ?? "",
    number: approval.number,
    issuedOn: approval.issuedOn,
    expiresOn: approval.expiresOn,
  };
}

/** The three fixed slots, each filled from its live approval or empty, then the admin's own. */
function rowsOf(approvals: readonly Approval[]): Row[] {
  const fixed = FIXED_KINDS.map((kind): Row => {
    const approval = approvals.find((row) => row.kind === kind);
    return approval
      ? rowOf(approval)
      : { key: kind, id: undefined, kind, label: "", number: "", issuedOn: null, expiresOn: null };
  });
  return [...fixed, ...approvals.filter((row) => row.kind === "other").map(rowOf)];
}

const expectedOf = (approvals: readonly Approval[]) =>
  approvals.map(({ id, kind, label, number, issuedOn, expiresOn }) => ({
    id,
    kind,
    label,
    number,
    issuedOn,
    expiresOn,
  }));

/** A fixed slot with nothing in it is not added; an own approval always is. */
const isIncluded = (row: Row) =>
  row.kind === "other" || row.number.trim() !== "" || row.issuedOn !== null || row.expiresOn !== null;

const draftOf = (row: Row): ApprovalDraft => ({
  kind: row.kind,
  label: row.kind === "other" ? row.label.trim() : null,
  number: row.number.trim(),
  issuedOn: row.issuedOn,
  expiresOn: row.expiresOn,
});

/**
 * The Approvals sheet (spec 0012, AC-7): RERA, NA order, and layout approval as fixed slots, then up to 20 of the
 * admin's own with a name. Each has a number, an issue date no later than today, and an expiry no earlier than
 * the issue date. The list saves as one; a refused row is marked on its field, by the sheet's own check or the
 * server's `rowIndex`, and every typed value stays.
 */
export function ApprovalsEditor({
  siteId,
  approvals,
  today,
  open,
  onOpenChange,
}: EditorProps & { approvals: readonly Approval[]; today: string }) {
  const t = useTranslations("siteProfile");
  const trpc = useTRPC();
  const refresh = useRefreshProfile();
  const failure = useSaveFailure();
  const id = useId();
  const [expected, setExpected] = useState(() => expectedOf(approvals));
  const [rows, setRows] = useState(() => rowsOf(approvals));
  const [errors, setErrors] = useState<ReadonlyMap<string, RowErrors>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation(trpc.sites.setApprovals.mutationOptions());
  const focusAfterRender = useFocusAfterRender();
  const own = rows.filter((row) => row.kind === "other");
  const fieldId = (row: Row, field: RowField) => `${id}-${row.key}-${field}`;
  const addId = `${id}-add`;

  const change = (key: string, patch: Partial<Row>) => {
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    const current = errors.get(key);
    if (current) {
      const cleared = Object.fromEntries(Object.entries(current).filter(([field]) => !(field in patch)));
      setErrors(new Map(errors).set(key, cleared));
    }
  };

  const addOwn = () => {
    const key = crypto.randomUUID();
    setRows([...rows, { key, id: undefined, kind: "other", label: "", number: "", issuedOn: null, expiresOn: null }]);
    requestAnimationFrame(() => document.getElementById(`${id}-${key}-label`)?.focus());
  };

  const removeOwn = (key: string) => {
    const at = own.findIndex((row) => row.key === key);
    const left = own.filter((row) => row.key !== key);
    setRows(rows.filter((row) => row.key !== key));
    const next = left[Math.min(at, left.length - 1)];
    focusAfterRender(next ? `${id}-${next.key}-remove` : addId);
  };

  /** Marks the rows that cannot be saved and moves focus to the first. */
  const show = (next: ReadonlyMap<string, RowErrors>) => {
    setErrors(next);
    const firstRow = rows.find((row) => next.has(row.key));
    const firstField = firstRow
      ? (["label", "number", "issuedOn", "expiresOn"] as const).find((field) => next.get(firstRow.key)?.[field])
      : undefined;
    if (firstRow && firstField) focusFirst([fieldId(firstRow, firstField)]);
  };

  const refusalErrors = (included: readonly Row[], refusal: ApprovalRefusal) => {
    const row = included[refusal.rowIndex];
    const { field, key } = APPROVAL_REFUSAL_KEYS[refusal.outcome];
    return new Map(row ? [[row.key, { [field]: t(key) }]] : []);
  };

  const submit = () => {
    setProblem(null);
    const included = rows.filter(isIncluded);
    const found = new Map<string, RowErrors>();
    for (const row of included) {
      const rowErrors: RowErrors = {};
      if (row.kind === "other" && row.label.trim() === "") rowErrors.label = t("approvals.labelRequired");
      if (row.number.trim() === "") {
        rowErrors.number = row.kind === "other" ? t("approvals.numberRequired") : t("approvals.numberForDates");
      }
      if (Object.keys(rowErrors).length > 0) found.set(row.key, rowErrors);
    }
    if (found.size > 0) {
      show(found);
      return;
    }
    const drafts = included.map(draftOf);
    const refusal = approvalRefusalOf(drafts, today);
    if (refusal) {
      show(refusalErrors(included, refusal));
      return;
    }
    setErrors(new Map());

    save.mutate(
      {
        siteId,
        expected,
        approvals: included.map((row, index) => ({ ...(row.id ? { id: row.id } : {}), ...drafts[index]! })),
      },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "saved":
              toast.success(t("edit.saved", { card: t("approvals.title") }));
              refresh();
              onOpenChange(false);
              return;
            case "stale":
              setExpected(expectedOf(result.current));
              setRows(rowsOf(result.current));
              setProblem(t("edit.stale"));
              refresh();
              return;
            default:
              show(refusalErrors(included, result));
          }
        },
        onError: (error) => {
          setProblem(failure(error));
          refresh();
        },
      },
    );
  };

  const fields = (row: Row, rowErrors: RowErrors) => (
    <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
      {row.kind === "other" ? (
        <TextField
          id={fieldId(row, "label")}
          label={t("approvals.label")}
          value={row.label}
          onChange={(label) => change(row.key, { label })}
          error={rowErrors.label}
          required
          maxLength={APPROVAL_LABEL_MAX}
          autoComplete="off"
          className="sm:col-span-2"
        />
      ) : null}
      <TextField
        id={fieldId(row, "number")}
        label={t("approvals.number")}
        value={row.number}
        onChange={(number) => change(row.key, { number })}
        error={rowErrors.number}
        required={row.kind === "other"}
        maxLength={APPROVAL_NUMBER_MAX}
        autoComplete="off"
        spellCheck={false}
        className="sm:col-span-2"
      />
      <DateField
        id={fieldId(row, "issuedOn")}
        label={t("approvals.issued")}
        value={row.issuedOn}
        onChange={(issuedOn) => change(row.key, { issuedOn })}
        error={rowErrors.issuedOn}
        max={today}
      />
      <DateField
        id={fieldId(row, "expiresOn")}
        label={t("approvals.expires")}
        value={row.expiresOn}
        onChange={(expiresOn) => change(row.key, { expiresOn })}
        error={rowErrors.expiresOn}
        min={row.issuedOn ?? undefined}
      />
    </div>
  );

  return (
    <EditSurface
      open={open}
      onOpenChange={onOpenChange}
      title={t("approvals.editTitle")}
      description={t("approvals.editDescription")}
      problem={problem}
      saving={save.isPending}
      onSubmit={submit}
    >
      <FieldGroup>
        {rows
          .flatMap((row) => (row.kind === "other" ? [] : [{ row, kind: row.kind }]))
          .map(({ row, kind }) => (
            <FieldSet key={row.key}>
              <FieldLegend>{t(APPROVAL_KIND_KEYS[kind])}</FieldLegend>
              {fields(row, errors.get(row.key) ?? {})}
            </FieldSet>
          ))}

        <section aria-labelledby={`${id}-own`} className="flex flex-col gap-4">
          <h3 id={`${id}-own`} className="font-semibold text-heading">
            {t("approvals.own")}
          </h3>
          {own.length === 0 ? <p className="text-sm text-muted-foreground">{t("approvals.ownNone")}</p> : null}
          {own.map((row, index) => {
            const name = row.label.trim();
            return (
              // The legend stays the fieldset's first child, so it names the group; the remove button sits beside it.
              <div key={row.key} className="relative rounded-lg border p-4">
                <FieldSet>
                  <FieldLegend className="pr-14">{t("approvals.ownRow", { n: index + 1 })}</FieldLegend>
                  {fields(row, errors.get(row.key) ?? {})}
                </FieldSet>
                <Button
                  id={`${id}-${row.key}-remove`}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute top-1 right-1"
                  aria-label={name ? t("approvals.remove", { name }) : t("approvals.removeUnnamed", { n: index + 1 })}
                  onClick={() => removeOwn(row.key)}
                >
                  <Trash2Icon aria-hidden="true" />
                </Button>
              </div>
            );
          })}
          <div className="flex flex-col gap-1.5">
            <Button
              id={addId}
              type="button"
              variant="outline"
              className="self-start"
              disabled={own.length >= OWN_APPROVALS_MAX}
              aria-describedby={`${addId}-hint`}
              onClick={addOwn}
            >
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              {t("approvals.addOwn")}
            </Button>
            <FieldDescription id={`${addId}-hint`}>{t("approvals.ownFull")}</FieldDescription>
          </div>
        </section>
      </FieldGroup>
    </EditSurface>
  );
}

/** A date with its label and error; the calendar trigger shares the label's name. */
function DateField({
  id,
  label,
  value,
  onChange,
  error,
  min,
  max,
}: {
  id: string;
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  error: string | undefined;
  min?: string | undefined;
  max?: string | undefined;
}) {
  const t = useTranslations("siteProfile.approvals");
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        {label}
      </FieldLabel>
      <DateInput
        id={id}
        labelId={`${id}-label`}
        value={value}
        onValueChange={onChange}
        placeholder={t("datePlaceholder")}
        formatValue={formatDate}
        {...(min ? { min } : {})}
        {...(max ? { max } : {})}
        aria-invalid={error ? true : undefined}
        {...(error ? { "aria-describedby": `${id}-error` } : {})}
      />
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}
