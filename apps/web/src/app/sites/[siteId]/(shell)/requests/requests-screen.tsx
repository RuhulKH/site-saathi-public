"use client";

import {
  REJECT_REASON_MIN_LENGTH,
  REQUEST_NOTE_MAX_LENGTH,
  type RequestView,
} from "@site-saathi/api/modules/requests/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { ToggleGroup, ToggleGroupItem } from "@site-saathi/ui/components/toggle-group";
import { cn } from "@site-saathi/ui/lib/utils";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, CircleCheckIcon, InboxIcon, StoreIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useMemo, useState } from "react";

import { DateTimeText } from "@/components/domain/date-time-text";
import { MoneyText } from "@/components/domain/money-text";
import { StatusBadge } from "@/components/domain/status-badge";
import { CLOSE_REASON_MESSAGE_KEYS, RESERVED_REASON_MESSAGE_KEYS } from "@/i18n/request-keys";
import { STATUS_MESSAGE_KEYS } from "@/i18n/status-keys";
import { useSiteEvents } from "@/lib/site-events";
import { useTRPC } from "@/utils/trpc";

import { priceResultsOf } from "../plots/board-filters";

export type RequestRow = inferRouterOutputs<AppRouter>["requests"]["list"]["requests"][number];
type DecideResult = inferRouterOutputs<AppRouter>["requests"]["decide"];
type Refusal = Exclude<DecideResult, { outcome: "approved" | "rejected" }>;

/** The last approval on this screen, shown until the next one: where staff book it. */
type Approved = { plotNumber: string; buyer: string; holdId: string };

const VIEW_KEYS = {
  open: { tab: "tabs.open", emptyTitle: "empty.openTitle", emptyDescription: "empty.openDescription" },
  decided: { tab: "tabs.decided", emptyTitle: "empty.decidedTitle", emptyDescription: "empty.decidedDescription" },
} as const satisfies Record<RequestView, Record<string, string>>;

const isView = (value: unknown): value is RequestView => value === "open" || value === "decided";

/** A refused decision in words (AC-11, AC-14). */
function useRefusalText() {
  const t = useTranslations("requests");
  const tAll = useTranslations();
  return (result: Refusal): string => {
    switch (result.outcome) {
      case "not_open":
        return t("refused.notOpen");
      case "plot_changed":
        return t("refused.plotChanged", {
          number: result.plotNumber,
          status: tAll(STATUS_MESSAGE_KEYS[result.status]),
        });
      case "hold_limit":
        return t("refused.holdLimit", { number: result.heldPlotNumber });
      case "own_request":
        return t("refused.ownRequest");
      case "site_not_open":
        return t("refused.siteNotOpen");
    }
  };
}

/**
 * Requests (spec 0014, AC-9 to AC-12): the site's requests as cards, 50 at a time, in two views: Open, oldest first,
 * and Decided, newest first. A request the caller may decide offers Approve, which holds the plot for the buyer (the
 * hold then waits at the counter), and Reject with a reason. Each card prices the plot under the list in force. The
 * list refetches on `requests.changed`, so every open screen shows a new or decided request within a second.
 */
export function RequestsScreen({ siteId }: { siteId: string }) {
  const t = useTranslations("requests");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [view, setView] = useState<RequestView>("open");
  const [deciding, setDeciding] = useState<{ row: RequestRow; decision: "approve" | "reject" } | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [approved, setApproved] = useState<Approved | null>(null);
  const requests = useInfiniteQuery(
    trpc.requests.list.infiniteQueryOptions(
      { siteId, view },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );
  // AC-9: the list price, from the board's plots and the list in force (spec 0010), as the plot panel shows it.
  const plots = useQuery(trpc.plots.list.queryOptions({ siteId }));
  const prices = useQuery(trpc.prices.current.queryOptions({ siteId }));
  const priced = useMemo(() => priceResultsOf(plots.data?.plots ?? [], prices.data?.list), [plots.data, prices.data]);
  const rows = requests.data?.pages.flatMap((page) => page.requests) ?? [];
  const refetch = () => {
    for (const queryKey of [trpc.requests.list.pathKey(), trpc.requests.decidableCount.pathKey()]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
  useSiteEvents(siteId, {
    onEvent: (event) => {
      if (event.type === "requests.changed") refetch();
      if (event.type === "prices.changed" && event.scope === "in_force")
        void queryClient.invalidateQueries({ queryKey: trpc.prices.current.pathKey() });
    },
    onSync: refetch,
  });
  const decide = (row: RequestRow, decision: "approve" | "reject") => {
    setDeciding({ row, decision });
    setDialogOpen(true);
  };

  return (
    <div className="flex flex-col gap-5">
      <ToggleGroup
        aria-label={t("tabs.label")}
        className="max-w-full flex-wrap"
        value={[view]}
        onValueChange={([next]) => {
          if (isView(next)) setView(next);
        }}
      >
        {(["open", "decided"] as const).map((value) => (
          <ToggleGroupItem key={value} value={value}>
            {t(VIEW_KEYS[value].tab)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {approved ? (
        <Alert variant="success" role="status">
          <CircleCheckIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("approve.approved", { number: approved.plotNumber, buyer: approved.buyer })}
            <Link
              href={`/sites/${siteId}/counter?hold=${approved.holdId}` as Route}
              className={buttonVariants({ variant: "outline" })}
            >
              <StoreIcon data-icon="inline-start" aria-hidden="true" />
              {t("approve.openAtCounter")}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {requests.data ? (
        rows.length === 0 ? (
          <Empty className="border p-6 md:p-10">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h2>{t(VIEW_KEYS[view].emptyTitle)}</h2>
              </EmptyTitle>
              <EmptyDescription>{t(VIEW_KEYS[view].emptyDescription)}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ul aria-label={t(VIEW_KEYS[view].tab)} className="grid gap-3 lg:grid-cols-2">
              {rows.map((row) => {
                const price = priced.get(row.plot.id);
                return (
                  <li key={row.id} className="flex">
                    <RequestCard
                      row={row}
                      pricePaise={price?.ok ? price.listPricePaise : null}
                      onDecide={(decision) => decide(row, decision)}
                    />
                  </li>
                );
              })}
            </ul>
            {requests.hasNextPage ? (
              <Button
                variant="outline"
                className="self-center"
                loading={requests.isFetchingNextPage}
                onClick={() => void requests.fetchNextPage()}
              >
                {t("loadMore")}
              </Button>
            ) : null}
          </>
        )
      ) : requests.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("failed")}
            <Button variant="outline" onClick={() => void requests.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          <p role="status" className="sr-only">
            {t("loading")}
          </p>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-44 rounded-xl" />
          ))}
        </div>
      )}

      <ApproveDialog
        siteId={siteId}
        request={deciding?.decision === "approve" ? deciding.row : null}
        open={dialogOpen && deciding?.decision === "approve"}
        onOpenChange={setDialogOpen}
        onApproved={setApproved}
      />
      <RejectDialog
        siteId={siteId}
        request={deciding?.decision === "reject" ? deciding.row : null}
        open={dialogOpen && deciding?.decision === "reject"}
        onOpenChange={setDialogOpen}
      />
    </div>
  );
}

function Fact({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-base text-heading break-words">{children}</dd>
    </div>
  );
}

/** A decided request's outcome in words (AC-12): approved, rejected with its reason or why the system closed it, or withdrawn. */
function Outcome({ row }: { row: RequestRow }) {
  const t = useTranslations("requests");
  if (row.status === "approved") return <>{t("outcome.approved")}</>;
  if (row.status === "withdrawn") return <>{t("status.withdrawn")}</>;
  if (row.closeReason) return <>{t(CLOSE_REASON_MESSAGE_KEYS[row.closeReason])}</>;
  return <>{t("outcome.rejectedWith", { reason: row.decisionNote ?? "" })}</>;
}

/**
 * One request (AC-9): the plot, its status, and its list price, the buyer, when it was sent and by whom where allowed,
 * the note, and for a decided one the outcome. A decider also sees the buyer's other open requests and held plot.
 */
function RequestCard({
  row,
  pricePaise,
  onDecide,
}: {
  row: RequestRow;
  pricePaise: bigint | null;
  onDecide: (decision: "approve" | "reject") => void;
}) {
  const t = useTranslations("requests");
  const tPlots = useTranslations("plots");
  const activity = row.buyerActivity;
  return (
    <article className="flex w-full flex-col gap-4 rounded-xl border bg-card p-4 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-heading tabular-nums">
          {t("card.plot", { number: row.plot.number })}
        </h2>
        <StatusBadge status={row.plot.status} />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label={t("card.buyer")}>
          <span className="font-semibold">{row.buyer.name}</span>
        </Fact>
        <Fact label={t("card.mobile")}>
          <span className="tabular-nums">{formatPhone(row.buyer.mobile)}</span>
        </Fact>
        <Fact label={t("card.price")}>
          {pricePaise === null ? (
            <span className="text-muted-foreground">{t("card.noPrice")}</span>
          ) : (
            <MoneyText paise={pricePaise} className="font-semibold" />
          )}
        </Fact>
        <Fact label={t("card.sent")}>
          {/* Wraps after the date on a phone, where two columns are narrow. */}
          <DateTimeText value={row.createdAt} className="whitespace-normal" />
        </Fact>
        {row.sentBy ? (
          <Fact label={t("card.sentBy")}>
            {row.sentBy === "buyer" ? t("card.sentByBuyer") : (row.sentBy.name ?? t("card.missingUser"))}
          </Fact>
        ) : null}
        {row.reason ? <Fact label={t("card.reason")}>{tPlots(RESERVED_REASON_MESSAGE_KEYS[row.reason])}</Fact> : null}
        {row.note ? (
          <Fact label={t("card.note")} className="col-span-2">
            <span className="whitespace-pre-line">{row.note}</span>
          </Fact>
        ) : null}
        {row.status !== "open" ? (
          <>
            <Fact label={t("card.outcome")} className="col-span-2">
              <span className="font-semibold">
                <Outcome row={row} />
              </span>
            </Fact>
            {row.decidedAt ? (
              <Fact label={t("card.decided")}>
                <DateTimeText value={row.decidedAt} className="whitespace-normal" />
              </Fact>
            ) : null}
            {row.decidedBy ? (
              <Fact label={t("card.decidedBy")}>{row.decidedBy.name ?? t("card.missingUser")}</Fact>
            ) : null}
          </>
        ) : null}
        {activity && (activity.openRequestPlots.length > 0 || activity.heldPlotNumber) ? (
          <Fact label={t("card.activity")} className="col-span-2">
            <span className="flex flex-col">
              {activity.openRequestPlots.length > 0 ? (
                <span>
                  {t("card.alsoRequested", {
                    count: activity.openRequestPlots.length,
                    plots: activity.openRequestPlots.join(", "),
                  })}
                </span>
              ) : null}
              {activity.heldPlotNumber ? <span>{t("card.holds", { number: activity.heldPlotNumber })}</span> : null}
            </span>
          </Fact>
        ) : null}
      </dl>
      {row.canDecide ? (
        <div className="mt-auto flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            aria-label={t("reject.actionLabel", { number: row.plot.number })}
            onClick={() => onDecide("reject")}
          >
            {t("reject.action")}
          </Button>
          <Button
            aria-label={t("approve.actionLabel", { number: row.plot.number })}
            onClick={() => onDecide("approve")}
          >
            {t("approve.action")}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

/** Approve (AC-10, AC-11): confirms the plot and buyer; a refusal reads in words and the request stays as it was. */
function ApproveDialog({
  siteId,
  request,
  open,
  onOpenChange,
  onApproved,
}: {
  siteId: string;
  request: RequestRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApproved: (approved: Approved) => void;
}) {
  const t = useTranslations("requests");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refusalText = useRefusalText();
  const [failure, setFailure] = useState<string | null>(null);
  const decide = useMutation(trpc.requests.decide.mutationOptions());

  const confirm = () => {
    if (!request) return;
    setFailure(null);
    decide.mutate(
      { siteId, requestId: request.id, decision: "approve" },
      {
        onSuccess: (result) => {
          for (const queryKey of [
            trpc.requests.list.pathKey(),
            trpc.requests.decidableCount.pathKey(),
            trpc.holds.listActive.pathKey(),
          ]) {
            void queryClient.invalidateQueries({ queryKey });
          }
          if (result.outcome === "approved") {
            toast.success(t("approve.approved", { number: result.plotNumber, buyer: request.buyer.name }));
            onApproved({ plotNumber: result.plotNumber, buyer: request.buyer.name, holdId: result.holdId });
            onOpenChange(false);
            return;
          }
          if (result.outcome !== "rejected") setFailure(refusalText(result));
        },
        onError: () => setFailure(t("refused.failed")),
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setFailure(null);
        onOpenChange(next);
      }}
    >
      <DialogContent closeLabel={t("approve.cancel")}>
        {request ? (
          <div className="grid gap-5">
            <DialogHeader>
              <DialogTitle>{t("approve.title", { number: request.plot.number })}</DialogTitle>
              <DialogDescription>
                {t("approve.description", { number: request.plot.number, buyer: request.buyer.name })}
              </DialogDescription>
            </DialogHeader>
            {failure ? (
              <Alert variant="destructive" role="alert">
                <CircleAlertIcon aria-hidden="true" />
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("approve.cancel")}
              </Button>
              <Button type="button" variant="claim" loading={decide.isPending} onClick={confirm}>
                {decide.isPending ? t("approve.approving") : t("approve.confirm")}
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Reject (AC-12): a reason of 5 to 500 characters the requester reads; a request no longer open says so. */
function RejectDialog({
  siteId,
  request,
  open,
  onOpenChange,
}: {
  siteId: string;
  request: RequestRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("requests");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("reject.cancel")}>
        {request ? (
          <RejectForm key={request.id} siteId={siteId} request={request} onDone={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RejectForm({ siteId, request, onDone }: { siteId: string; request: RequestRow; onDone: () => void }) {
  const t = useTranslations("requests");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refusalText = useRefusalText();
  const id = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const decide = useMutation(trpc.requests.decide.mutationOptions());

  const submit = () => {
    setFailure(null);
    if (reason.trim().length < REJECT_REASON_MIN_LENGTH) {
      setError(t("reject.reasonRequired"));
      return;
    }
    decide.mutate(
      { siteId, requestId: request.id, decision: "reject", note: reason.trim() },
      {
        onSuccess: (result) => {
          for (const queryKey of [trpc.requests.list.pathKey(), trpc.requests.decidableCount.pathKey()]) {
            void queryClient.invalidateQueries({ queryKey });
          }
          if (result.outcome === "rejected") {
            toast.success(t("reject.rejected", { number: request.plot.number }));
            onDone();
            return;
          }
          if (result.outcome !== "approved") setFailure(refusalText(result));
        },
        onError: () => setFailure(t("refused.failed")),
      },
    );
  };

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("reject.title", { number: request.plot.number })}</DialogTitle>
        <DialogDescription>{t("reject.description", { buyer: request.buyer.name })}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${id}-reason`} required>
          {t("reject.reason")}
        </FieldLabel>
        <Textarea
          id={`${id}-reason`}
          value={reason}
          maxLength={REQUEST_NOTE_MAX_LENGTH}
          onChange={(event) => {
            setReason(event.target.value);
            setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        />
        <FieldDescription id={`${id}-hint`}>{t("reject.reasonHint")}</FieldDescription>
        <FieldError id={`${id}-error`}>{error}</FieldError>
      </Field>
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("reject.cancel")}
        </Button>
        <Button type="submit" variant="destructive" loading={decide.isPending}>
          {decide.isPending ? t("reject.rejecting") : t("reject.confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
