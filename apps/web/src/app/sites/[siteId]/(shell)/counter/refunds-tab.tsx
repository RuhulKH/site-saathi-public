"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime, formatMoney, formatPhone } from "@site-saathi/i18n/format";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@site-saathi/ui/components/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@site-saathi/ui/components/input-group";
import { Label } from "@site-saathi/ui/components/label";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, HandCoinsIcon, SearchIcon, SearchXIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { NOT_REFUND_DUE_MESSAGE_KEYS, RELEASED_REASON_MESSAGE_KEYS } from "@/i18n/holds-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { SEARCH_DEBOUNCE_MS, useDebounced } from "@/lib/use-debounced";
import { useTRPC } from "@/utils/trpc";

import { RefundResult, type RefundPaid } from "./refund-result";

type DueRefund = inferRouterOutputs<AppRouter>["refunds"]["listDue"]["refunds"][number];

/** The site's Refund due tokens, newest ended first, searchable (spec 0016, AC-8). Live through `holds.changed`. */
function useRefundsDue(siteId: string, query: string) {
  const trpc = useTRPC();
  const q = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  return useInfiniteQuery(
    trpc.refunds.listDue.infiniteQueryOptions(
      { siteId, ...(q ? { q } : {}) },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );
}

/**
 * The counter's Refunds due tab (spec 0016, AC-8, AC-9): every token to pay back, with its buyer, plot, amount, token
 * receipt, and how its hold ended. Refund asks first, then pays it back and shows the refund receipt to print.
 */
export function RefundsTab({ siteId }: { siteId: string }) {
  const t = useTranslations("counter");
  const tb = useTranslations("booking");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [query, setQuery] = useState("");
  const due = useRefundsDue(siteId, query);
  const refunds = due.data?.pages.flatMap((page) => page.refunds) ?? [];
  // The token to pay back, with the clientRef made when Refund was pressed, kept across retries.
  const [confirming, setConfirming] = useState<{ row: DueRefund; clientRef: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [paid, setPaid] = useState<RefundPaid | null>(null);
  const record = useMutation(trpc.refunds.record.mutationOptions());

  const payBack = (entry: { row: DueRefund; clientRef: string }) => {
    setFailure(null);
    record.mutate(
      { siteId, tokenPaymentId: entry.row.tokenPaymentId, clientRef: entry.clientRef },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.refunds.listDue.pathKey() });
          setConfirming(null);
          if (result.outcome === "refunded") {
            setPaid({
              paymentId: result.payment.id,
              receiptNumber: result.payment.receiptNumber,
              receipt: result.receipt,
              replayed: result.replayed,
            });
          } else {
            toast(t(NOT_REFUND_DUE_MESSAGE_KEYS[result.reason]));
          }
        },
        onError: (error) => {
          const reason = bookingErrorOf(error);
          setFailure(tb(reason ? BOOKING_ERROR_MESSAGE_KEYS[reason] : "errors.failed"));
        },
      },
    );
  };

  if (paid) {
    return (
      <section
        aria-label={t("refunds.title")}
        className="rounded-xl border bg-card p-4 shadow-card md:p-6 print:border-0 print:p-0 print:shadow-none"
      >
        <RefundResult
          siteId={siteId}
          result={paid}
          actionLabel={t("refundResult.back")}
          onAction={() => setPaid(null)}
        />
      </section>
    );
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-card md:p-6 print:hidden"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={`${id}-title`} className="text-lg font-semibold text-heading">
          {t("refunds.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("refunds.description")}</p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-search`} className="sr-only">
          {t("refunds.searchLabel")}
        </Label>
        <InputGroup className="md:max-w-md">
          <InputGroupAddon>
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            placeholder={t("refunds.searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
      </div>

      {due.isPending ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="sr-only">
            {t("refunds.loading")}
          </p>
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-20 rounded-lg" />
          ))}
        </div>
      ) : due.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("refunds.failed")}
            <Button variant="outline" onClick={() => void due.refetch()}>
              {t("refunds.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : refunds.length === 0 ? (
        <Empty className="p-6 md:p-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">{query.trim() ? <SearchXIcon /> : <HandCoinsIcon />}</EmptyMedia>
            <EmptyTitle>
              <h3>{query.trim() ? t("refunds.noMatchTitle") : t("refunds.emptyTitle")}</h3>
            </EmptyTitle>
            <EmptyDescription>
              {query.trim() ? t("refunds.noMatchDescription") : t("refunds.emptyDescription")}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <ul aria-labelledby={`${id}-title`} className="flex flex-col divide-y rounded-lg border">
            {refunds.map((row) => (
              <li
                key={row.tokenPaymentId}
                className="flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="truncate text-base font-semibold text-heading">{row.customer.name}</p>
                  <p className="text-sm text-muted-foreground tabular-nums">{formatPhone(row.customer.mobile)}</p>
                  <p className="text-sm text-heading tabular-nums">
                    {t("refunds.rowDetail", {
                      plot: row.plot.number,
                      amount: formatMoney(row.amountPaise),
                      receipt: row.receiptNumber,
                    })}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {t("refunds.endedLine", {
                      ended:
                        row.endedAs === "expired"
                          ? t("refunds.expired")
                          : t("refunds.released", { reason: tb(RELEASED_REASON_MESSAGE_KEYS[row.endedAs]) }),
                      when: formatDateTime(row.endedAt),
                    })}
                  </p>
                </div>
                <Button
                  variant="outline"
                  className="md:shrink-0"
                  aria-label={t("refunds.refundLabel", {
                    amount: formatMoney(row.amountPaise),
                    name: row.customer.name,
                  })}
                  onClick={() => setConfirming({ row, clientRef: crypto.randomUUID() })}
                >
                  <HandCoinsIcon data-icon="inline-start" aria-hidden="true" />
                  {t("refunds.refund")}
                </Button>
              </li>
            ))}
          </ul>
          {due.hasNextPage ? (
            <Button variant="outline" loading={due.isFetchingNextPage} onClick={() => void due.fetchNextPage()}>
              {t("refunds.loadMore")}
            </Button>
          ) : null}
        </>
      )}

      <Dialog open={confirming !== null} onOpenChange={(open) => (open ? null : setConfirming(null))}>
        <DialogContent closeLabel={tb("panel.close")}>
          {confirming ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t("refunds.confirmTitle", {
                    amount: formatMoney(confirming.row.amountPaise),
                    name: confirming.row.customer.name,
                  })}
                </DialogTitle>
                <DialogDescription>
                  {t("refunds.confirmDetail", {
                    receipt: confirming.row.receiptNumber,
                    plot: confirming.row.plot.number,
                  })}
                </DialogDescription>
              </DialogHeader>
              {failure ? (
                <Alert variant="destructive" role="alert">
                  <CircleAlertIcon aria-hidden="true" />
                  <AlertDescription>{failure}</AlertDescription>
                </Alert>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setConfirming(null)}>
                  {t("refunds.keep")}
                </Button>
                <Button type="button" loading={record.isPending} onClick={() => payBack(confirming)}>
                  {record.isPending ? t("refunds.paying") : t("refunds.confirm")}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
