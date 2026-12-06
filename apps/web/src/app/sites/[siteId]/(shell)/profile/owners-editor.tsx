"use client";

import {
  isSharePct,
  OWNERS_MAX,
  ownersRefusalOf,
  SHARES_TOTAL,
  sharePctOf,
  sharesTotalOf,
  type OwnersRefusal,
} from "@site-saathi/api/modules/sites/rules";
import { Button } from "@site-saathi/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@site-saathi/ui/components/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { toast } from "@site-saathi/ui/components/sonner";
import { Switch } from "@site-saathi/ui/components/switch";
import { cn } from "@site-saathi/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { CircleCheckIcon, CircleXIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "@/utils/trpc";

import type { EditorProps } from "./details-editor";
import { focusFirst, TextField, useFocusAfterRender, useRefreshProfile, useSaveFailure } from "./edit-fields";
import { EditSurface } from "./edit-surface";
import type { SiteProfile } from "./profile-screen";

type Owner = NonNullable<SiteProfile["owners"]>[number];
type Candidate = NonNullable<SiteProfile["admin"]>["ownerCandidates"][number];

/** One row of the sheet; the name is kept from when the person was picked, so a refusal can still name them. */
type Row = { key: string; userId: string | null; name: string; share: string; canApprove: boolean };

type RowField = "person" | "share";
type RowErrors = Partial<Record<RowField, string>>;

const rowsOf = (owners: readonly Owner[]): Row[] =>
  owners.map((owner) => ({
    key: owner.id,
    userId: owner.userId,
    name: owner.name,
    share: owner.sharePct,
    canApprove: owner.canApproveReserved,
  }));

const expectedOf = (owners: readonly Owner[]) =>
  owners.map(({ id, userId, sharePct, canApproveReserved }) => ({ id, userId, sharePct, canApproveReserved }));

const TOTAL_ICONS = { exact: CircleCheckIcon, short: TriangleAlertIcon, over: CircleXIcon } as const;
const TOTAL_TONES = { exact: "text-success-text", short: "text-warning-text", over: "text-destructive-text" } as const;

/**
 * The Owners sheet (spec 0012, AC-9): each owner picked from the site's land owners not already listed, with a
 * share (above 0, at most 100, two decimal places) and the "Can approve reserved plot requests" switch. The total
 * shows as it is typed, with what is left to reach 100.00. The list saves as one: it totals exactly 100.00, or is
 * empty. A refused row is marked on its field, by the sheet's own check or the server's answer, and every typed
 * value stays.
 */
export function OwnersEditor({
  siteId,
  owners,
  candidates,
  open,
  onOpenChange,
}: EditorProps & { owners: readonly Owner[]; candidates: readonly Candidate[] }) {
  const t = useTranslations("siteProfile");
  const trpc = useTRPC();
  const refresh = useRefreshProfile();
  const failure = useSaveFailure();
  const id = useId();
  const [expected, setExpected] = useState(() => expectedOf(owners));
  const [rows, setRows] = useState(() => rowsOf(owners));
  const [errors, setErrors] = useState<ReadonlyMap<string, RowErrors>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const save = useMutation(trpc.sites.setOwners.mutationOptions());
  const focusAfterRender = useFocusAfterRender();
  const fieldId = (row: Row, field: RowField) => `${id}-${row.key}-${field}`;
  const addId = `${id}-add`;

  const chosen = new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])));
  const free = candidates.filter((candidate) => !chosen.has(candidate.userId));
  const total = sharesTotalOf(rows.map((row) => ({ sharePct: row.share })));
  const totalState = total === SHARES_TOTAL ? "exact" : total < SHARES_TOTAL ? "short" : "over";
  const TotalIcon = TOTAL_ICONS[totalState];

  const change = (key: string, patch: Partial<Row>, cleared: readonly RowField[]) => {
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    const current = errors.get(key);
    if (current) {
      const left = Object.fromEntries(
        Object.entries(current).filter(([field]) => !cleared.includes(field as RowField)),
      );
      setErrors(new Map(errors).set(key, left));
    }
  };

  const add = () => {
    const key = crypto.randomUUID();
    // A new owner starts with what is left to reach 100.00, so a second owner often needs no typing.
    const share = total < SHARES_TOTAL ? sharePctOf(SHARES_TOTAL - total) : "";
    setRows([...rows, { key, userId: null, name: "", share, canApprove: false }]);
    requestAnimationFrame(() => document.getElementById(`${id}-${key}-person`)?.focus());
  };

  const remove = (key: string) => {
    const at = rows.findIndex((row) => row.key === key);
    const removed = rows[at];
    const left = rows.filter((row) => row.key !== key);
    setRows(left);
    if (removed?.name) setAnnouncement(t("owners.removed", { name: removed.name }));
    const next = left[Math.min(at, left.length - 1)];
    focusAfterRender(next ? `${id}-${next.key}-remove` : addId);
  };

  /** Marks the rows that cannot be saved and moves focus to the first. */
  const show = (next: ReadonlyMap<string, RowErrors>) => {
    setErrors(next);
    const firstRow = rows.find((row) => next.has(row.key));
    const firstField = firstRow
      ? (["person", "share"] as const).find((field) => next.get(firstRow.key)?.[field])
      : undefined;
    if (firstRow && firstField) focusFirst([fieldId(firstRow, firstField)]);
  };

  const showRefusal = (refusal: OwnersRefusal) => {
    switch (refusal.outcome) {
      case "duplicate_owner": {
        const row = rows[refusal.rowIndex];
        show(new Map(row ? [[row.key, { person: t("owners.duplicate") }]] : []));
        return;
      }
      case "not_land_owner": {
        const strangers = new Set(refusal.userIds);
        show(
          new Map(
            rows.flatMap((row) =>
              row.userId && strangers.has(row.userId)
                ? [[row.key, { person: t("owners.notLandOwner", { name: row.name }) }] as const]
                : [],
            ),
          ),
        );
        return;
      }
      case "shares_not_100":
        setErrors(new Map());
        setProblem(t("owners.sharesNot100", { total: refusal.totalPct }));
        focusFirst([rows[0] && fieldId(rows[0], "share")]);
    }
  };

  const submit = () => {
    setProblem(null);
    const found = new Map<string, RowErrors>();
    for (const row of rows) {
      const rowErrors: RowErrors = {};
      if (!row.userId) rowErrors.person = t("owners.personRequired");
      if (!isSharePct(row.share)) rowErrors.share = t("owners.shareInvalid");
      if (Object.keys(rowErrors).length > 0) found.set(row.key, rowErrors);
    }
    if (found.size > 0) {
      show(found);
      return;
    }
    const drafts = rows.map((row) => ({
      userId: row.userId ?? "",
      sharePct: row.share.trim(),
      canApproveReserved: row.canApprove,
    }));
    const refusal = ownersRefusalOf(drafts, new Set(candidates.map((candidate) => candidate.userId)));
    if (refusal) {
      showRefusal(refusal);
      return;
    }
    setErrors(new Map());

    save.mutate(
      { siteId, expected, owners: drafts },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "saved":
              toast.success(t("edit.saved", { card: t("owners.title") }));
              refresh();
              onOpenChange(false);
              return;
            case "stale":
              setExpected(expectedOf(result.current));
              setRows(rowsOf(result.current));
              setErrors(new Map());
              setProblem(t("edit.stale"));
              refresh();
              return;
            case "owner_has_plots": {
              // Spec 0014, AC-18: the owner left out still has Owner share plots; their row is gone, so the list names them.
              const person = [...owners, ...candidates].find((owner) => owner.userId === result.userId);
              setErrors(new Map());
              setProblem(t("owners.ownerHasPlots", { name: person?.name ?? "", plots: result.plotNumbers.join(", ") }));
              return;
            }
            default:
              showRefusal(result);
              // A role removed meanwhile also leaves the picker.
              if (result.outcome === "not_land_owner") refresh();
          }
        },
        onError: (error) => {
          setProblem(failure(error));
          refresh();
        },
      },
    );
  };

  const addHint =
    candidates.length === 0
      ? t("owners.noCandidates")
      : rows.length >= OWNERS_MAX
        ? t("owners.full")
        : free.length === 0
          ? t("owners.allListed")
          : t("owners.addHint");

  return (
    <EditSurface
      open={open}
      onOpenChange={onOpenChange}
      title={t("owners.editTitle")}
      description={t("owners.editDescription")}
      problem={problem}
      saving={save.isPending}
      onSubmit={submit}
    >
      <FieldGroup>
        {rows.length === 0 ? <p className="text-muted-foreground">{t("owners.none")}</p> : null}
        {rows.map((row, index) => {
          const rowErrors = errors.get(row.key) ?? {};
          const personId = fieldId(row, "person");
          // This row's own person stays pickable, even one who is no longer a land owner, so the refusal can name them.
          const options = [
            ...(row.userId && !candidates.some((candidate) => candidate.userId === row.userId)
              ? [{ userId: row.userId, name: row.name }]
              : []),
            ...candidates.filter((candidate) => candidate.userId === row.userId || !chosen.has(candidate.userId)),
          ];
          const personName = (value: string | null) =>
            options.find((option) => option.userId === value)?.name ?? t("owners.personPlaceholder");
          return (
            // The legend stays the fieldset's first child, so it names the group; the remove button sits beside it.
            <div key={row.key} className="relative rounded-lg border p-4">
              <FieldSet>
                <FieldLegend className="pr-14">{t("owners.row", { n: index + 1 })}</FieldLegend>
                <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-[1fr_9rem]">
                  <Field data-invalid={rowErrors.person ? true : undefined}>
                    <FieldLabel id={`${personId}-label`} htmlFor={personId} required>
                      {t("owners.person")}
                    </FieldLabel>
                    <Select
                      value={row.userId}
                      onValueChange={(value) => {
                        const userId = typeof value === "string" ? value : null;
                        const name = options.find((option) => option.userId === userId)?.name ?? "";
                        change(row.key, { userId, name }, ["person"]);
                      }}
                    >
                      <SelectTrigger
                        id={personId}
                        aria-labelledby={`${personId}-label`}
                        aria-invalid={rowErrors.person ? true : undefined}
                        aria-describedby={rowErrors.person ? `${personId}-error` : undefined}
                        className="w-full"
                      >
                        <SelectValue>{personName}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {options.map((option) => (
                          <SelectItem key={option.userId} value={option.userId}>
                            {option.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {rowErrors.person ? <FieldError id={`${personId}-error`}>{rowErrors.person}</FieldError> : null}
                  </Field>
                  <TextField
                    id={fieldId(row, "share")}
                    label={t("owners.shareLabel")}
                    value={row.share}
                    onChange={(share) => change(row.key, { share }, ["share"])}
                    error={rowErrors.share}
                    required
                    maxLength={6}
                    inputMode="decimal"
                    autoComplete="off"
                  />
                  <label className="flex min-h-hit items-center gap-3 text-base font-semibold text-heading sm:col-span-2">
                    <Switch
                      checked={row.canApprove}
                      onCheckedChange={(canApprove) => change(row.key, { canApprove }, [])}
                    />
                    {t("owners.canApprove")}
                  </label>
                </div>
              </FieldSet>
              <Button
                id={`${id}-${row.key}-remove`}
                type="button"
                variant="ghost"
                size="icon"
                className="absolute top-1 right-1"
                aria-label={
                  row.name ? t("owners.remove", { name: row.name }) : t("owners.removeUnnamed", { n: index + 1 })
                }
                onClick={() => remove(row.key)}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </div>
          );
        })}

        {rows.length > 0 ? (
          <div className="flex flex-col gap-1 border-t pt-4">
            <dl className="flex items-baseline justify-between gap-4">
              <dt className="font-semibold text-heading">{t("owners.total")}</dt>
              <dd className="font-bold text-heading tabular-nums">
                {t("owners.totalValue", { total: sharePctOf(total) })}
              </dd>
            </dl>
            <p className={cn("inline-flex items-center gap-1.5 text-sm font-semibold", TOTAL_TONES[totalState])}>
              <TotalIcon aria-hidden="true" className="size-4 shrink-0" />
              {totalState === "exact"
                ? t("owners.totalExact")
                : totalState === "short"
                  ? t("owners.totalShort", { left: sharePctOf(SHARES_TOTAL - total) })
                  : t("owners.totalOver", { over: sharePctOf(total - SHARES_TOTAL) })}
            </p>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Button
            id={addId}
            type="button"
            variant="outline"
            className="self-start"
            disabled={free.length === 0 || rows.length >= OWNERS_MAX}
            aria-describedby={`${addId}-hint`}
            onClick={add}
          >
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("owners.add")}
          </Button>
          <FieldDescription id={`${addId}-hint`}>{addHint}</FieldDescription>
        </div>
        <p role="status" className="sr-only">
          {announcement}
        </p>
      </FieldGroup>
    </EditSurface>
  );
}
