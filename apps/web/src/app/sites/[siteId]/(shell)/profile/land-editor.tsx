"use client";

import {
  isSiteArea,
  landReadOf,
  SURVEY_NUMBER_MAX,
  SURVEY_NUMBERS_MAX,
  type CardValuesOf,
} from "@site-saathi/api/modules/sites/rules";
import { Button } from "@site-saathi/ui/components/button";
import { FieldGroup } from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import { PlusIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "@/utils/trpc";

import type { EditorProps } from "./details-editor";
import { focusFirst, TextField, useFocusAfterRender, useRefreshProfile, useSaveFailure } from "./edit-fields";
import { EditSurface } from "./edit-surface";
import type { SiteProfile } from "./profile-screen";

type Form = { totalArea: string; surveyNumbers: string[]; entry: string };

type Errors = { totalArea?: string; entry?: string };

function formOf(read: CardValuesOf<"land">): Form {
  return { totalArea: read.totalAreaSqft ?? "", surveyNumbers: read.surveyNumbers, entry: "" };
}

/**
 * The Land sheet (spec 0012, AC-6): the total area in sq ft, and the survey and khasra numbers as a list kept in the
 * order entered. Enter or Add puts the typed number in the list, a repeat (ignoring case) is refused there, and
 * each entry has its own labelled remove button. A number still typed when the admin saves goes in too.
 */
export function LandEditor({ siteId, site, open, onOpenChange }: EditorProps & { site: SiteProfile["site"] }) {
  const t = useTranslations("siteProfile");
  const trpc = useTRPC();
  const refresh = useRefreshProfile();
  const failure = useSaveFailure();
  const id = useId();
  const [expected, setExpected] = useState(() => landReadOf(site));
  const [form, setForm] = useState(() => formOf(expected));
  const [errors, setErrors] = useState<Errors>({});
  const [announcement, setAnnouncement] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation(trpc.sites.updateProfile.mutationOptions());
  const focusAfterRender = useFocusAfterRender();
  const ids = { totalArea: `${id}-area`, entry: `${id}-entry` };

  /** The list with the typed number added, or why it can't go in. */
  const withEntry = (): { numbers: string[] } | { error: string } => {
    const entry = form.entry.trim();
    if (entry === "") return { error: t("land.surveyBlank") };
    if (form.surveyNumbers.some((number) => number.toLowerCase() === entry.toLowerCase())) {
      return { error: t("land.surveyRepeat", { number: entry }) };
    }
    if (form.surveyNumbers.length >= SURVEY_NUMBERS_MAX) return { error: t("land.surveyFull") };
    return { numbers: [...form.surveyNumbers, entry] };
  };

  const add = () => {
    const next = withEntry();
    if ("error" in next) {
      setErrors({ ...errors, entry: next.error });
      return;
    }
    setForm({ ...form, surveyNumbers: next.numbers, entry: "" });
    setErrors({ ...errors, entry: undefined });
    setAnnouncement(t("land.surveyAdded", { number: next.numbers.at(-1) ?? "", count: next.numbers.length }));
  };

  const remove = (index: number) => {
    const number = form.surveyNumbers[index] ?? "";
    const numbers = form.surveyNumbers.filter((_, at) => at !== index);
    setForm({ ...form, surveyNumbers: numbers });
    setAnnouncement(t("land.surveyRemoved", { number, count: numbers.length }));
    // Focus moves to the entry that took its place, else the one before, else the number field.
    focusAfterRender(numbers.length === 0 ? ids.entry : `${id}-remove-${Math.min(index, numbers.length - 1)}`);
  };

  const submit = () => {
    setProblem(null);
    const area = form.totalArea.trim().replace(/,/g, "");
    const pending = form.entry.trim() === "" ? { numbers: form.surveyNumbers } : withEntry();
    const next: Errors = {
      ...(area === "" || isSiteArea(area) ? {} : { totalArea: t("land.totalAreaInvalid") }),
      ...("error" in pending ? { entry: pending.error } : {}),
    };
    setErrors(next);
    focusFirst([next.totalArea && ids.totalArea, next.entry && ids.entry]);
    if (Object.keys(next).length > 0 || "error" in pending) return;
    if (pending.numbers !== form.surveyNumbers) setForm({ ...form, surveyNumbers: pending.numbers, entry: "" });

    save.mutate(
      {
        siteId,
        card: "land",
        expected,
        values: { totalAreaSqft: area === "" ? null : area, surveyNumbers: pending.numbers },
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "saved") {
            toast.success(t("edit.saved", { card: t("land.title") }));
            refresh();
            onOpenChange(false);
          } else if (result.outcome === "stale" && result.current.card === "land") {
            setExpected(result.current.values);
            setForm(formOf(result.current.values));
            setErrors({});
            setProblem(t("edit.stale"));
            refresh();
          } else {
            setProblem(t("edit.failed"));
            refresh();
          }
        },
        onError: (error) => {
          setProblem(failure(error));
          refresh();
        },
      },
    );
  };

  return (
    <EditSurface
      open={open}
      onOpenChange={onOpenChange}
      title={t("land.editTitle")}
      description={t("land.editDescription")}
      problem={problem}
      saving={save.isPending}
      onSubmit={submit}
    >
      <FieldGroup>
        <TextField
          id={ids.totalArea}
          label={t("land.totalAreaLabel")}
          value={form.totalArea}
          onChange={(totalArea) => setForm({ ...form, totalArea })}
          hint={t("land.totalAreaHint")}
          error={errors.totalArea}
          inputMode="decimal"
          autoComplete="off"
          className="max-w-xs"
        />
        <div className="flex flex-col gap-3">
          <TextField
            id={ids.entry}
            label={t("land.surveyNew")}
            value={form.entry}
            onChange={(entry) => {
              setForm({ ...form, entry });
              if (errors.entry) setErrors({ ...errors, entry: undefined });
            }}
            hint={t("land.surveyHint")}
            error={errors.entry}
            maxLength={SURVEY_NUMBER_MAX}
            autoComplete="off"
            onKeyDown={(event) => {
              // Enter adds the number instead of saving the sheet.
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }}
          />
          <Button type="button" variant="outline" className="self-start" onClick={add}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("land.surveyAdd")}
          </Button>
          <section aria-labelledby={`${id}-list-label`} className="flex flex-col gap-2">
            <h3 id={`${id}-list-label`} className="text-sm font-semibold text-heading">
              {t("land.surveyNumbers")}
            </h3>
            {form.surveyNumbers.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("land.surveyEmpty")}</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {form.surveyNumbers.map((number, index) => (
                  <li
                    key={number}
                    className="inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pr-0.5 pl-3"
                  >
                    <span className="text-sm font-semibold break-all text-heading tabular-nums">{number}</span>
                    <Button
                      id={`${id}-remove-${index}`}
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="rounded-full"
                      aria-label={t("land.surveyRemove", { number })}
                      onClick={() => remove(index)}
                    >
                      <XIcon aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p role="status" className="sr-only">
              {announcement}
            </p>
          </section>
        </div>
      </FieldGroup>
    </EditSurface>
  );
}
