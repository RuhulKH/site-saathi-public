"use client";

import type { HistoryEntityType } from "@site-saathi/api/audit/entity-types";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Badge } from "@site-saathi/ui/components/badge";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { PLOT_STATUSES, type PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightIcon,
  CircleAlertIcon,
  EyeIcon,
  HistoryIcon,
  InfoIcon,
  PencilIcon,
  PlusIcon,
  PrinterIcon,
  ShieldCheckIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";

import {
  AUDIT_ACTION_KEYS,
  AUDIT_EVENT_KEYS,
  AUDIT_FIELD_KEYS,
  AUDIT_OTHER_WHAT_KEYS,
  AUDIT_RECORD_KEYS,
  AUDIT_VALUE_KEYS,
  AUDIT_WHAT_KEYS,
  entryIn,
  type WordedEntityType,
} from "@/i18n/audit-keys";
import { APPROVAL_KIND_KEYS, STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";
import type { AuditHistoryPage } from "@/lib/server-api";
import { useTRPC } from "@/utils/trpc";

import { DateTimeText } from "./date-time-text";
import { MoneyText } from "./money-text";
import { StatusBadge } from "./status-badge";

export type AuditHistoryEntry = AuditHistoryPage["entries"][number];
type FieldChange = AuditHistoryEntry["changes"][number];
type Subject = NonNullable<AuditHistoryEntry["subject"]>;

/** Technical columns no reader needs (spec 0006, AC-10). */
const HIDDEN_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "tenant_id",
  "site_id",
  "created_at",
  "updated_at",
  "created_by",
  "updated_by",
  "deleted_by",
  "status_version",
  "status_changed_at",
]);

/**
 * Columns an entry's subject line already says: the owner's person and the approval's kind (spec 0013), a request's
 * plot (spec 0014), and an allocation's plot, broker, and who ended it (spec 0015).
 */
const SUBJECT_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
  site_owner: new Set(["user_id"]),
  site_approval: new Set(["kind"]),
  request: new Set(["plot_id"]),
  broker_allocation: new Set(["plot_id", "broker_id", "ended_by"]),
};

const PLOT_STATUS_FIELDS: ReadonlySet<string> = new Set(["status", "status_before_block"]);

/** A hold's set aside status to return to is a plot status too (spec 0014). */
const isPlotStatusField = (entityType: string, field: string) =>
  (entityType === "plot" && PLOT_STATUS_FIELDS.has(field)) || (entityType === "hold" && field === "restore_status");

const isPlotStatus = (value: unknown): value is PlotStatus =>
  typeof value === "string" && (PLOT_STATUSES as readonly string[]).includes(value);

const isEmpty = (value: unknown) =>
  value === null || value === undefined || (Array.isArray(value) && value.length === 0);

const isWordedEntityType = (value: string): value is WordedEntityType => Object.hasOwn(AUDIT_WHAT_KEYS, value);

/**
 * One stored value in words: money and dates through the formatters, statuses and enums as words, and a site's
 * state by name (spec 0013).
 */
export function AuditValue({ entityType, field, value }: { entityType: string; field: string; value: unknown }) {
  const t = useTranslations("audit");
  const tp = useTranslations("siteProfile");
  if (isEmpty(value)) return <span className="font-normal text-muted-foreground">{t("values.notSet")}</span>;
  if (field.endsWith("_paise") && typeof value === "number") return <MoneyText paise={value} />;
  if (field.endsWith("_at") && typeof value === "string") return <DateTimeText value={value} />;
  // A DATE column (an approval's issued and expiry dates) is stored as the day alone.
  if (field.endsWith("_on") && typeof value === "string") return <DateTimeText value={value} variant="date" />;
  if (isPlotStatusField(entityType, field) && isPlotStatus(value)) return <StatusBadge status={value} />;
  const state =
    entityType === "site" && field === "address_state" && typeof value === "string"
      ? entryIn(STATE_MESSAGE_KEYS, value)
      : undefined;
  if (state) return <span>{tp(state)}</span>;
  // Spec 0015: an allocation's mode reads Exclusive or Shared.
  if (entityType === "broker_allocation" && field === "exclusive" && typeof value === "boolean")
    return <span>{t(value ? "values.allocationMode.exclusive" : "values.allocationMode.shared")}</span>;
  if (typeof value === "boolean") return <span>{t(value ? "values.yes" : "values.no")}</span>;
  if (typeof value === "string") {
    const known = isWordedEntityType(entityType)
      ? entryIn(entryIn(AUDIT_VALUE_KEYS[entityType], field), value)
      : undefined;
    return <span className="break-all">{known ? t(known) : value}</span>;
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item !== null && typeof item === "object" ? JSON.stringify(item) : String(item),
    );
    return <span>{items.join(", ")}</span>;
  }
  if (typeof value === "object") return <span>{t("values.detailsChanged")}</span>;
  return <span className="tabular-nums">{String(value)}</span>;
}

/** An update that only moved deleted_at reads as one "Removed" or "Restored" line (AC-10). */
function softDeleteOf(entry: AuditHistoryEntry): "removed" | "restored" | null {
  if (entry.op !== "update") return null;
  const change = entry.changes.find((candidate) => candidate.field === "deleted_at");
  if (!change) return null;
  if (change.before === null && change.after !== null) return "removed";
  if (change.before !== null && change.after === null) return "restored";
  return null;
}

/** The lines worth reading: technical fields and the subject's own hidden, and an insert's unset fields left out. */
function visibleChanges(entry: AuditHistoryEntry): FieldChange[] {
  const subjectFields = entryIn(SUBJECT_FIELDS, entry.entityType);
  return entry.changes.filter(
    (change) =>
      !HIDDEN_FIELDS.has(change.field) &&
      !subjectFields?.has(change.field) &&
      !(entry.op === "insert" && isEmpty(change.after)),
  );
}

const MARKER_ICONS = {
  reprinted: PrinterIcon,
  viewed: EyeIcon,
  event: InfoIcon,
  removed: ArchiveIcon,
  restored: ArchiveRestoreIcon,
  insert: PlusIcon,
  delete: Trash2Icon,
  update: PencilIcon,
} satisfies Record<string, LucideIcon>;

function markerOf(entry: AuditHistoryEntry, softDelete: "removed" | "restored" | null): keyof typeof MARKER_ICONS {
  if (entry.kind === "event") {
    if (entry.action === "receipt.reprinted") return "reprinted";
    if (entry.action === "audit.viewed") return "viewed";
    return "event";
  }
  if (softDelete) return softDelete;
  if (entry.op === "insert") return "insert";
  if (entry.op === "delete") return "delete";
  return "update";
}

/** What happened: the event, or the kind of change to which record. */
function useWhat() {
  const t = useTranslations("audit");
  return (entry: AuditHistoryEntry) => {
    if (entry.kind === "event") {
      const key = entryIn(AUDIT_EVENT_KEYS, entry.action);
      if (key) return t(key);
      if (entry.outcome === "denied") return t("events.accessDenied");
      return t(entry.actor.superAdmin ? "events.accessSuperAdmin" : "events.other");
    }
    const op = entry.op ?? "update";
    if (entry.entityType === "payment" && op === "insert" && reverses(entry)) return t("what.reversal");
    return t(isWordedEntityType(entry.entityType) ? AUDIT_WHAT_KEYS[entry.entityType][op] : AUDIT_OTHER_WHAT_KEYS[op]);
  };
}

const reverses = (entry: AuditHistoryEntry) =>
  entry.changes.some((change) => change.field === "reverses_payment_id" && change.after !== null);

/** Who made it: a user's name, or the system, a database login, or unknown (AC-10). */
function Actor({ actor }: { actor: AuditHistoryEntry["actor"] }) {
  const t = useTranslations("audit");
  const name =
    actor.type === "user"
      ? (actor.name ?? t("actor.missingUser"))
      : actor.type === "system"
        ? t("actor.system", { name: actor.id ?? "" })
        : actor.type === "database"
          ? t("actor.database", { name: actor.id ?? "" })
          : t("actor.unknown");
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>
        {t("actor.label")} <span className="font-semibold text-heading">{name}</span>
      </span>{" "}
      {actor.superAdmin ? (
        <Badge variant="info">
          <ShieldCheckIcon data-icon="inline-start" aria-hidden="true" />
          {t("actor.superAdmin")}
        </Badge>
      ) : null}
    </span>
  );
}

/** True when the entry ended an allocation (its end reason was set), so its line says who ended it (spec 0015). */
const endsAllocation = (entry: AuditHistoryEntry) =>
  entry.entityType === "broker_allocation" &&
  entry.changes.some((change) => change.field === "end_reason" && change.after !== null);

/**
 * Which approval, owner, request, or allocation an entry is about: the approval's kind or own name, or the owner (spec
 * 0013), the request's plot (spec 0014), or the allocation's broker, with who ended it on the entry that did (spec
 * 0015).
 */
function SubjectLine({ subject, entry }: { subject: Subject; entry: AuditHistoryEntry }) {
  const t = useTranslations("audit");
  const tp = useTranslations("siteProfile");
  if (subject.type === "allocation") {
    const ender =
      subject.endedBy === "system" ? t("subject.theSystem") : (subject.endedBy?.name ?? t("actor.missingUser"));
    return (
      <p className="text-sm font-semibold text-heading">
        {t("subject.allocation", { broker: subject.broker ?? t("actor.missingUser") })}
        {subject.endedBy !== null && endsAllocation(entry) ? (
          <>
            {" "}
            <span className="font-normal">{t("subject.allocationEndedBy", { name: ender })}</span>
          </>
        ) : null}
      </p>
    );
  }
  const text =
    subject.type === "owner"
      ? t("subject.owner", { name: subject.name ?? t("actor.missingUser") })
      : subject.type === "request"
        ? t("subject.request", { number: subject.plotNumber })
        : t("subject.approval", {
            name: subject.kind === "other" ? (subject.label ?? "") : tp(APPROVAL_KIND_KEYS[subject.kind]),
          });
  return <p className="text-sm font-semibold text-heading">{text}</p>;
}

function ChangeLine({ entry, change }: { entry: AuditHistoryEntry; change: FieldChange }) {
  const t = useTranslations("audit");
  const labelKey = isWordedEntityType(entry.entityType)
    ? entryIn(AUDIT_FIELD_KEYS[entry.entityType], change.field)
    : undefined;
  const value = (side: unknown) => <AuditValue entityType={entry.entityType} field={change.field} value={side} />;

  return (
    <div className="flex flex-col gap-1 px-4 py-3 md:flex-row md:items-center md:gap-4">
      <dt className="text-sm text-muted-foreground md:w-48 md:shrink-0">
        {labelKey ? t(labelKey) : t("fields.fallback", { field: change.field })}
      </dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold text-heading">
        {entry.op === "update" ? (
          <>
            {value(change.before)}
            {/* The arrow stays with the new value, so a wrapped line starts with it. */}
            <span className="flex min-w-0 items-center gap-2">
              <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="sr-only"> {t("changes.changedTo")} </span>
              {value(change.after)}
            </span>
          </>
        ) : (
          value(entry.op === "delete" ? change.before : change.after)
        )}
      </dd>
    </div>
  );
}

/** One entry on the timeline: what, who, when, why, and the field changes. */
export function AuditEntryItem({ entry }: { entry: AuditHistoryEntry }) {
  const t = useTranslations("audit");
  const what = useWhat();
  const titleId = useId();
  const softDelete = softDeleteOf(entry);
  const Icon = MARKER_ICONS[markerOf(entry, softDelete)];
  const changes = softDelete ? [] : visibleChanges(entry);
  const actionKey = entryIn(AUDIT_ACTION_KEYS, entry.action);
  const why =
    entry.kind === "row_change" && entry.action
      ? t("why", { action: actionKey ? t(actionKey) : t("actions.other", { action: entry.action }) })
      : null;

  return (
    <li className="group relative flex gap-4 pb-8 last:pb-0">
      <span
        aria-hidden="true"
        className="absolute top-12 bottom-1 left-5 w-px -translate-x-1/2 bg-border group-last:hidden"
      />
      <span
        aria-hidden="true"
        className="relative flex size-10 shrink-0 items-center justify-center rounded-full border bg-accent text-accent-foreground"
      >
        <Icon className="size-5" />
      </span>
      <article aria-labelledby={titleId} className="flex min-w-0 flex-1 flex-col gap-2 pt-1.5">
        <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
          <h3 id={titleId} className="flex flex-wrap items-center gap-2 text-base font-semibold text-heading">
            {what(entry)}{" "}
            {entry.outcome === "denied" ? (
              <Badge variant="destructive">
                <CircleAlertIcon data-icon="inline-start" aria-hidden="true" />
                {t("refused")}
              </Badge>
            ) : null}
          </h3>
          <DateTimeText value={entry.recordedAt} className="text-sm text-muted-foreground" />
        </div>
        {entry.subject ? <SubjectLine subject={entry.subject} entry={entry} /> : null}
        <div className="text-sm text-muted-foreground">
          <Actor actor={entry.actor} />
        </div>
        {why ? <p className="text-sm text-foreground">{why}</p> : null}
        {entry.reason ? <p className="text-sm text-foreground">{t("reason", { reason: entry.reason })}</p> : null}
        {softDelete ? (
          <p className="flex items-center gap-2 text-sm font-semibold text-heading">
            <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
            {t(softDelete === "removed" ? "changes.removed" : "changes.restored")}
          </p>
        ) : null}
        {changes.length > 0 ? (
          <dl aria-label={t("changes.label")} className="mt-1 flex flex-col divide-y rounded-lg border bg-muted">
            {changes.map((change) => (
              <ChangeLine key={change.field} entry={entry} change={change} />
            ))}
          </dl>
        ) : null}
      </article>
    </li>
  );
}

function recordName(t: ReturnType<typeof useTranslations<"audit">>, record: AuditHistoryPage["record"]) {
  if (!record.label)
    return t(record.entityType === "payment" ? "record.paymentWithoutReceipt" : AUDIT_RECORD_KEYS[record.entityType], {
      label: "",
    });
  return t(AUDIT_RECORD_KEYS[record.entityType], { label: record.label });
}

function TimelineSkeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="sr-only">
        {label}
      </p>
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex gap-4">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-2 pt-1.5">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-20 w-full rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  );
}

export type AuditHistoryCardProps = {
  /** The first page's record; undefined while it loads. */
  record: AuditHistoryPage["record"] | undefined;
  entries: AuditHistoryEntry[];
  status: "loading" | "error" | "ready";
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
};

/** The record card: its name, then every entry newest first, with loading, empty, and error states. */
export function AuditHistoryCard({
  record,
  entries,
  status,
  hasMore,
  loadingMore,
  onLoadMore,
  onRetry,
}: AuditHistoryCardProps) {
  const t = useTranslations("audit");

  return (
    <Card>
      {record || status === "loading" ? (
        <CardHeader className="border-b">
          <CardTitle>
            {record ? (
              <h2 className="flex flex-wrap items-center gap-2 text-xl font-bold">
                {recordName(t, record)}{" "}
                {record.deleted ? (
                  <Badge variant="secondary">
                    <ArchiveIcon data-icon="inline-start" aria-hidden="true" />
                    {t("record.removed")}
                  </Badge>
                ) : null}
              </h2>
            ) : (
              <Skeleton className="h-7 w-40" />
            )}
          </CardTitle>
          {record && entries.length > 0 ? (
            <CardDescription>{t("record.shown", { count: entries.length })}</CardDescription>
          ) : null}
        </CardHeader>
      ) : null}
      <CardContent>
        {status === "loading" ? (
          <TimelineSkeleton label={t("list.loading")} />
        ) : status === "error" ? (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertTitle>{t("list.failedTitle")}</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-3">
              {t("list.failedDescription")}
              <Button variant="outline" onClick={onRetry}>
                {t("list.retry")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : entries.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HistoryIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h3>{t("list.emptyTitle")}</h3>
              </EmptyTitle>
              <EmptyDescription>{t("list.emptyDescription")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol aria-label={t("list.label")} className="flex flex-col">
            {entries.map((entry) => (
              <AuditEntryItem key={entry.id} entry={entry} />
            ))}
          </ol>
        )}
      </CardContent>
      {status === "ready" && entries.length > 0 ? (
        <CardFooter className="justify-center border-t py-4">
          {hasMore ? (
            <Button variant="outline" loading={loadingMore} onClick={onLoadMore}>
              {loadingMore ? t("list.loadingMore") : t("list.loadMore")}
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">{t("list.end")}</p>
          )}
        </CardFooter>
      ) : null}
    </Card>
  );
}

/**
 * A record's history (spec 0006, AC-10), read through `audit.history` a page at a time. The first
 * page records a view (AC-8), so it is fetched once per visit, never on window focus.
 */
export function AuditHistory({
  siteId,
  entityType,
  entityId,
}: {
  siteId: string;
  entityType: HistoryEntityType;
  entityId: string;
}) {
  const trpc = useTRPC();
  const history = useInfiniteQuery(
    trpc.audit.history.infiniteQueryOptions(
      { siteId, entityType, entityId },
      {
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        refetchOnWindowFocus: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    ),
  );

  return (
    <AuditHistoryCard
      record={history.data?.pages[0]?.record}
      entries={history.data?.pages.flatMap((page) => page.entries) ?? []}
      // A failed later page keeps the entries already shown; the query client's toast offers the retry.
      status={history.isPending ? "loading" : history.isError && !history.data ? "error" : "ready"}
      hasMore={history.hasNextPage}
      loadingMore={history.isFetchingNextPage}
      onLoadMore={() => history.fetchNextPage()}
      onRetry={() => history.refetch()}
    />
  );
}
