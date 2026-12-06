"use client";

import { MAX_SIDE_FT, type SummaryRow } from "@site-saathi/api/modules/maps/doc";
import { scaleFromLine } from "@site-saathi/api/modules/maps/geometry";
import { formatFeet, parseFeet } from "@site-saathi/api/modules/maps/lengths";
import { parseRange } from "@site-saathi/api/modules/maps/numbering";
import { MAX_EXPECTED_RANGES, MAX_PLOTS, MAX_SUMMARY_ROWS } from "@site-saathi/api/modules/maps/rules";
import type { DetectionReport } from "@site-saathi/api/modules/plans/detection";
import { Button } from "@site-saathi/ui/components/button";
import { FieldError } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import {
  DETECTION_METHOD_MESSAGE_KEYS,
  DETECTION_REASON_MESSAGE_KEYS,
  RANGE_PROBLEM_MESSAGE_KEYS,
} from "@/i18n/map-keys";

import { CommitField } from "./commit-field";
import { FoundScale, printedLength } from "./found-scale";
import { useEditor } from "./store";

/** A whole count of plots from 1 to the plot cap, or null. */
function parseCount(text: string): number | null {
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 && value <= MAX_PLOTS ? value : null;
}

/** A side for the summary table in feet, rounded to 2 decimals, or null. */
function parseSide(text: string): number | null {
  const feet = parseFeet(text);
  return feet !== null && feet <= MAX_SIDE_FT ? Math.round(feet * 100) / 100 : null;
}

/**
 * The Plan tab (AC-10, and the scale and north of AC-6 and AC-7): what detection found (spec 0008, AC-10),
 * then the plan's summary table and expected number ranges, typed once and checked against the map. Each
 * change is one undo step and saves with the draft; publish freezes them onto the version.
 */
export function PlanPanel({ detection }: { detection: DetectionReport | null }) {
  const t = useTranslations("mapEditor");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const scaleLine = useEditor((state) => state.doc.scaleLine);
  const northDeg = useEditor((state) => state.doc.northDeg);
  const setNorth = useEditor((state) => state.setNorth);
  const feetPerPixel = scaleFromLine(scaleLine);

  return (
    <div className="flex flex-col gap-8 p-5">
      <DetectionSection report={detection} />
      <SummarySection />
      <RangesSection />

      <section aria-labelledby={`${id}-scale`} className="flex flex-col gap-2">
        <h2 id={`${id}-scale`} className="text-base font-semibold text-heading">
          {t("plan.scaleTitle")}
        </h2>
        <p className="text-sm text-heading tabular-nums">
          {feetPerPixel === null
            ? t("scale.none")
            : t("scale.readout", { feet: Math.round(feetPerPixel * 100 * 100) / 100 })}
        </p>
        {scaleLine?.needsReview ? (
          // Spec 0008, AC-5: the scale found on the plan waits here until the admin confirms it or draws one.
          <FoundScale detection={detection} />
        ) : scaleLine ? (
          <p className="text-sm text-muted-foreground">{t("plan.scaleLine", printedLength(scaleLine.lengthFt))}</p>
        ) : null}
      </section>

      <section aria-labelledby={`${id}-north`} className="flex flex-col gap-2">
        <h2 id={`${id}-north`} className="text-base font-semibold text-heading">
          {t("plan.northTitle")}
        </h2>
        <CommitField
          label={t("plan.north")}
          hint={t("plan.northHint")}
          value={northDeg === null ? "" : String(northDeg)}
          disabled={readOnly}
          inputMode="decimal"
          className="max-w-56"
          commit={(text) => {
            if (text.trim() === "") {
              setNorth(null);
              return null;
            }
            const value = Math.round(Number(text) * 100) / 100;
            if (!Number.isFinite(value) || value < 0 || value >= 360) return t("plan.northInvalid");
            setNorth(value);
            return null;
          }}
        />
      </section>
    </div>
  );
}

/** Unplaced numbers listed in full up to this many; the count says how many there are in all. */
const UNPLACED_SHOWN = 12;

/** The detection report, written once when detection ended (spec 0008, AC-10). Counts only, never plan text. */
function DetectionSection({ report }: { report: DetectionReport | null }) {
  const t = useTranslations("mapEditor.plan");
  const tEditor = useTranslations("mapEditor");
  const id = useId();

  const rows: [string, string][] = report
    ? [
        [t("detectionMethod"), tEditor(DETECTION_METHOD_MESSAGE_KEYS[report.method ?? "none"])],
        [t("detectionPlots"), String(report.counts.plots)],
        [t("detectionNumbered"), String(report.counts.numbered)],
        [t("detectionSized"), String(report.counts.sized)],
        [t("detectionAreas"), String(report.counts.areas)],
        [t("detectionTableRows"), String(report.counts.tableRows)],
        [t("detectionScale"), report.scale ? t("detectionScaleVotes", report.scale) : t("detectionNoScale")],
      ]
    : [];
  const unplaced = report?.unplacedNumbers ?? [];
  const shown = unplaced.slice(0, UNPLACED_SHOWN).join(", ") + (unplaced.length > UNPLACED_SHOWN ? ", …" : "");

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold text-heading">
          {t("detectionTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("detectionHint")}</p>
      </div>
      {report === null ? (
        <p className="text-sm text-muted-foreground">{t("detectionCopied")}</p>
      ) : report.outcome !== "found" ? (
        <p className="text-sm text-heading">
          {t(report.outcome === "failed" ? "detectionFailed" : "detectionNone")}{" "}
          {report.reason ? tEditor(DETECTION_REASON_MESSAGE_KEYS[report.reason]) : null}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right font-medium text-heading tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {unplaced.length > 0 ? (
            <p className="text-sm text-heading">{t("detectionUnplaced", { count: unplaced.length, numbers: shown })}</p>
          ) : null}
        </>
      )}
    </section>
  );
}

function SummarySection() {
  const t = useTranslations("mapEditor.plan");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const summary = useEditor((state) => state.doc.summary);
  const setSummary = useEditor((state) => state.setSummary);
  const [draft, setDraft] = useState({ count: "", width: "", depth: "" });
  const [error, setError] = useState<string | null>(null);
  const total = summary.reduce((sum, row) => sum + row.count, 0);

  const replaceRow = (index: number, patch: Partial<SummaryRow>) =>
    setSummary(summary.map((row, other) => (other === index ? { ...row, ...patch } : row)));

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold text-heading">
          {t("summaryTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("summaryHint")}</p>
      </div>

      {summary.length > 0 ? (
        <ol className="flex flex-col gap-2">
          {summary.map((row, index) => (
            // Rows have no id of their own; the position is the row's name in the table.
            <li
              key={`${index}:${row.count}:${row.widthFt}:${row.depthFt}`}
              className="grid grid-cols-[1fr_1fr_1fr_auto] items-start gap-2"
            >
              <CommitField
                label={t("summaryCell", { column: t("summaryCount"), index: index + 1 })}
                hideLabel
                value={String(row.count)}
                disabled={readOnly}
                inputMode="numeric"
                commit={(text) => {
                  const count = parseCount(text);
                  if (count === null) return t("countInvalid");
                  replaceRow(index, { count });
                  return null;
                }}
              />
              <CommitField
                label={t("summaryCell", { column: t("summaryWidth"), index: index + 1 })}
                hideLabel
                value={formatFeet(row.widthFt)}
                disabled={readOnly}
                inputMode="decimal"
                commit={(text) => {
                  const widthFt = parseSide(text);
                  if (widthFt === null) return t("sideInvalid");
                  replaceRow(index, { widthFt });
                  return null;
                }}
              />
              <CommitField
                label={t("summaryCell", { column: t("summaryDepth"), index: index + 1 })}
                hideLabel
                value={formatFeet(row.depthFt)}
                disabled={readOnly}
                inputMode="decimal"
                commit={(text) => {
                  const depthFt = parseSide(text);
                  if (depthFt === null) return t("sideInvalid");
                  replaceRow(index, { depthFt });
                  return null;
                }}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("removeRow", { index: index + 1 })}
                disabled={readOnly}
                onClick={() => setSummary(summary.filter((_, other) => other !== index))}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="text-sm font-semibold text-heading tabular-nums" role="status">
        {t("summaryTotal", { count: total })}
      </p>

      <form
        noValidate
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const count = parseCount(draft.count);
          const widthFt = parseSide(draft.width);
          const depthFt = parseSide(draft.depth);
          if (count === null) return setError(t("countInvalid"));
          if (widthFt === null || depthFt === null) return setError(t("sideInvalid"));
          setSummary([...summary, { count, widthFt, depthFt }]);
          setDraft({ count: "", width: "", depth: "" });
          setError(null);
        }}
      >
        <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2">
          {(
            [
              ["count", t("summaryCount"), "numeric"],
              ["width", t("summaryWidth"), "decimal"],
              ["depth", t("summaryDepth"), "decimal"],
            ] as const
          ).map(([key, label, inputMode]) => (
            <div key={key} className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-${key}`} className="text-sm font-medium text-heading">
                {label}
              </label>
              <Input
                id={`${id}-${key}`}
                value={draft[key]}
                inputMode={inputMode}
                autoComplete="off"
                disabled={readOnly || summary.length >= MAX_SUMMARY_ROWS}
                onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
              />
            </div>
          ))}
          <Button
            type="submit"
            variant="outline"
            size="icon"
            aria-label={t("addRow")}
            disabled={readOnly || summary.length >= MAX_SUMMARY_ROWS}
          >
            <PlusIcon aria-hidden="true" />
          </Button>
        </div>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </form>
    </section>
  );
}

function RangesSection() {
  const t = useTranslations("mapEditor.plan");
  const tEditor = useTranslations("mapEditor");
  const id = useId();
  const readOnly = useEditor((state) => state.readOnly);
  const ranges = useEditor((state) => state.doc.expectedRanges);
  const setExpectedRanges = useEditor((state) => state.setExpectedRanges);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  /** The range as stored (trimmed, spaces around "to" tidied), or the reason it does not read. */
  const read = (text: string): { ok: true; range: string } | { ok: false; message: string } => {
    const range = text.trim().replace(/\s+to\s+/i, " to ");
    const parsed = parseRange(range);
    return parsed.ok
      ? { ok: true, range }
      : { ok: false, message: tEditor(RANGE_PROBLEM_MESSAGE_KEYS[parsed.problem]) };
  };

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold text-heading">
          {t("rangesTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("rangesHint")}</p>
      </div>

      {ranges.length > 0 ? (
        <ol className="flex flex-col gap-2">
          {ranges.map((range, index) => (
            <li key={`${index}:${range}`} className="grid grid-cols-[1fr_auto] items-start gap-2">
              <CommitField
                label={t("range", { index: index + 1 })}
                hideLabel
                value={range}
                disabled={readOnly}
                commit={(text) => {
                  const result = read(text);
                  if (!result.ok) return result.message;
                  setExpectedRanges(ranges.map((other, at) => (at === index ? result.range : other)));
                  return null;
                }}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("removeRange", { index: index + 1 })}
                disabled={readOnly}
                onClick={() => setExpectedRanges(ranges.filter((_, at) => at !== index))}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      ) : null}

      <form
        noValidate
        className="flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          const result = read(draft);
          if (!result.ok) return setError(result.message);
          setExpectedRanges([...ranges, result.range]);
          setDraft("");
          setError(null);
        }}
      >
        <label htmlFor={`${id}-new`} className="text-sm font-medium text-heading">
          {t("newRange")}
        </label>
        <div className="flex items-start gap-2">
          <Input
            id={`${id}-new`}
            value={draft}
            autoComplete="off"
            spellCheck={false}
            disabled={readOnly || ranges.length >= MAX_EXPECTED_RANGES}
            onChange={(event) => setDraft(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          <Button
            type="submit"
            variant="outline"
            size="icon"
            aria-label={t("addRange")}
            disabled={readOnly || ranges.length >= MAX_EXPECTED_RANGES}
          >
            <PlusIcon aria-hidden="true" />
          </Button>
        </div>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </form>
    </section>
  );
}
