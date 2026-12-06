"use client";

import type { BuyerFields } from "@site-saathi/api/modules/bookings/schema";
import { formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { PageHeader } from "@site-saathi/ui/components/app-shell";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { toast } from "@site-saathi/ui/components/sonner";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@site-saathi/ui/components/empty";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@site-saathi/ui/components/tabs";
import type { PlotStatus } from "@site-saathi/ui/lib/plot-status";
import { cn } from "@site-saathi/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, HandCoinsIcon, ReceiptIndianRupeeIcon, UserRoundPlusIcon } from "lucide-react";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useMemo, useState } from "react";

import { AreaText } from "@/components/domain/area-text";
import { DateTimeText } from "@/components/domain/date-time-text";
import { ReleaseHoldDialog } from "@/components/domain/release-hold-dialog";
import { StatusBadge } from "@/components/domain/status-badge";
import { useHoldLengthText } from "@/components/domain/time-left";
import { BOOKING_ERROR_MESSAGE_KEYS } from "@/i18n/booking-keys";
import { bookingErrorOf } from "@/lib/booking-errors";
import { statusById, useLivePlots } from "@/lib/live-plots";
import { useTRPC } from "@/utils/trpc";

import { BookingResult } from "./booking-result";
import { CashEntry, type Booked } from "./cash-entry";
import { CollectTab } from "./collect-tab";
import { HoldsQueue, type QueueHold } from "./holds-queue";
import { HoldDeadline } from "./hold-deadline";
import { DetailHeader, Fact, FormSkeleton } from "./panel-parts";
import { BrokerField, usePlotBrokers } from "./broker-field";
import { RefundResult, type RefundPaid } from "./refund-result";
import { RefundsTab } from "./refunds-tab";
import { TokenResult, type TokenTaken } from "./token-result";
import { WalkIn } from "./walk-in";

/**
 * The counter's jobs: booking a plot, taking cash toward a booking (spec 0011, AC-12), and paying back tokens
 * (spec 0016, AC-8).
 */
export type CounterTab = "book" | "collect" | "refunds";

type Mode =
  | { kind: "idle" }
  | { kind: "hold"; holdId: string; row?: QueueHold }
  | { kind: "walkIn"; plotId?: string }
  | { kind: "direct"; plot: { id: string; number: string }; buyer: BuyerFields; brokerId: string | null }
  | { kind: "booked"; result: Booked }
  | { kind: "token"; result: TokenTaken }
  | { kind: "refund"; result: RefundPaid };

type CounterScreenProps = {
  siteId: string;
  siteName: string;
  canRelease: boolean;
  /** `booking.discount` holders give a discount with a reason in the cash entry (spec 0010, AC-13). */
  canDiscount: boolean;
  /** Builder admins hold and book a Reserved or Owner share plot directly at Walk in (spec 0014, AC-15). */
  canTakeSetAside?: boolean;
  canViewHistory: boolean;
  /** `payment.record` holders get the Collect payment tab (spec 0011, AC-12). */
  canCollect: boolean;
  /** Spec 0016, AC-6: builder admins extend a hold, with a note. */
  canExtend?: boolean;
  /** `?hold=<id>`: Open at counter from the plot panel. */
  initialHoldId?: string;
  /** `?plot=<id>`: Hold for a buyer or Book now from the plot panel, which opens Walk in. */
  initialPlotId?: string;
  /** `?tab=collect`: opens the Collect payment tab. */
  initialTab?: CounterTab;
  /** `?tab=collect&booking=<id>`: opens the Collect payment tab with that booking chosen. */
  initialBookingId?: string;
};

/**
 * The counter (spec 0005, AC-18): the active holds queue on the left, the selected hold's cash
 * entry on the right (stacked under 768px, the work first), and Walk in for a buyer with no hold.
 * Collectors also get the Collect payment tab (spec 0011, AC-12). Both tabs stay mounted, so typed
 * amounts survive a switch.
 */
export function CounterScreen({
  siteId,
  siteName,
  canRelease,
  canDiscount,
  canTakeSetAside = false,
  canViewHistory,
  canCollect,
  canExtend = false,
  initialHoldId,
  initialPlotId,
  initialTab,
  initialBookingId,
}: CounterScreenProps) {
  const t = useTranslations("counter");
  const trpc = useTRPC();
  const plots = useQuery(trpc.plots.list.queryOptions({ siteId }));
  const live = useLivePlots(siteId);
  const statuses = useMemo(() => statusById(live.data), [live.data]);
  const statusOf = (plotId: string) => statuses.get(plotId)?.status;
  // Spec 0016, AC-4, AC-5: the site's token and lengths. Taking one is `payment.record`'s, the Collect payment
  // holders; a site with no token amount offers neither Take token nor Hold with token.
  const profile = useQuery({ ...trpc.sites.profile.queryOptions({ siteId }), enabled: canCollect });
  const holdRules = canCollect ? (profile.data?.holdRules ?? null) : null;
  const tokenPaise = holdRules?.tokenPaise ?? null;
  // Spec 0016, AC-8: the live count of tokens to pay back, for the tab's label; `holds.changed` refetches it.
  const refundsDue = useQuery({ ...trpc.refunds.listDue.queryOptions({ siteId, limit: 1 }), enabled: canCollect });
  const refundsCount = refundsDue.data?.total ?? 0;
  const [mode, setMode] = useState<Mode>(() =>
    initialHoldId
      ? { kind: "hold", holdId: initialHoldId }
      : initialPlotId
        ? { kind: "walkIn", plotId: initialPlotId }
        : { kind: "idle" },
  );
  const working = mode.kind !== "idle";
  const [tab, setTab] = useState<CounterTab>(canCollect && initialTab ? initialTab : "book");
  // Counts walk in entries: pressing Walk in buyer again starts a fresh form, never the last buyer's.
  const [walkInEntry, setWalkInEntry] = useState(0);
  const startWalkIn = () => {
    setWalkInEntry((count) => count + 1);
    setMode({ kind: "walkIn" });
    setTab("book");
  };

  const book = (
    <div className="grid items-start gap-6 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className={cn(working && "order-last md:order-none")}>
        <HoldsQueue
          siteId={siteId}
          selectedId={mode.kind === "hold" ? mode.holdId : null}
          onSelect={(row) => setMode({ kind: "hold", holdId: row.id, row })}
        />
      </div>

      <section
        aria-label={t("cash.title")}
        className={cn(
          "rounded-xl border bg-card p-4 shadow-card md:p-6",
          mode.kind === "booked" && "print:border-0 print:p-0 print:shadow-none",
        )}
      >
        {mode.kind === "idle" ? (
          <Empty className="border-0 p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HandCoinsIcon />
              </EmptyMedia>
              <EmptyTitle>
                <h2>{t("idle.title")}</h2>
              </EmptyTitle>
              <EmptyDescription>{t("idle.description")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={startWalkIn}>
                <UserRoundPlusIcon data-icon="inline-start" aria-hidden="true" />
                {t("walkIn")}
              </Button>
            </EmptyContent>
          </Empty>
        ) : mode.kind === "hold" ? (
          <SelectedHold
            key={mode.holdId}
            siteId={siteId}
            holdId={mode.holdId}
            row={mode.row}
            canRelease={canRelease}
            canDiscount={canDiscount}
            plotStatus={statusOf}
            token={
              holdRules && tokenPaise !== null
                ? { amountPaise: tokenPaise, holdMinutes: holdRules.tokenHoldMinutes }
                : null
            }
            extendMinutes={canExtend && holdRules ? holdRules.tokenHoldMinutes : null}
            onClose={() => setMode({ kind: "idle" })}
            onBooked={(result) => setMode({ kind: "booked", result })}
            onTokenTaken={(result) => setMode({ kind: "token", result })}
            onRefunded={(result) => setMode({ kind: "refund", result })}
          />
        ) : mode.kind === "walkIn" ? (
          plots.data ? (
            <WalkIn
              key={walkInEntry}
              siteId={siteId}
              plots={plots.data.plots}
              statusOf={statusOf}
              takesSetAside={canTakeSetAside}
              initialPlotNumber={plots.data.plots.find((plot) => plot.id === mode.plotId)?.number}
              tokenPaise={tokenPaise}
              showsRefunds={canCollect}
              onHeld={(holdId) => setMode({ kind: "hold", holdId })}
              onTokenHeld={(result) => setMode({ kind: "token", result })}
              onBookNow={({ plot, buyer, brokerId }) => setMode({ kind: "direct", plot, buyer, brokerId })}
              onCancel={() => setMode({ kind: "idle" })}
            />
          ) : (
            <FormSkeleton label={t("hold.loading")} />
          )
        ) : mode.kind === "direct" ? (
          <div className="flex flex-col gap-5">
            <DetailHeader
              title={t("hold.title", { number: mode.plot.number, name: mode.buyer.name })}
              description={t("walkInForm.title")}
              onClose={() => setMode({ kind: "idle" })}
            />
            <CashEntry
              key={`${mode.plot.id}:${mode.buyer.mobile}`}
              siteId={siteId}
              plot={mode.plot}
              buyer={{ name: mode.buyer.name, mobile: mode.buyer.mobile }}
              source={{ kind: "direct", plotId: mode.plot.id, buyer: mode.buyer }}
              plotStatus={statusOf(mode.plot.id)}
              canDiscount={canDiscount}
              brokerId={mode.brokerId}
              onBooked={(result) => setMode({ kind: "booked", result })}
            />
          </div>
        ) : mode.kind === "refund" ? (
          <RefundResult
            siteId={siteId}
            result={mode.result}
            actionLabel={t("refundResult.next")}
            onAction={() => setMode({ kind: "idle" })}
          />
        ) : mode.kind === "token" ? (
          <TokenResult
            siteId={siteId}
            result={mode.result}
            onOpenHold={(holdId) => setMode({ kind: "hold", holdId })}
          />
        ) : (
          <BookingResult
            siteId={siteId}
            result={mode.result}
            canViewHistory={canViewHistory}
            onNext={() => setMode({ kind: "idle" })}
          />
        )}
      </section>
    </div>
  );

  return (
    <>
      <PageHeader
        className="print:hidden"
        title={t("title")}
        description={t("description", { site: siteName })}
        actions={
          <Button variant="outline" onClick={startWalkIn}>
            <UserRoundPlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("walkIn")}
          </Button>
        }
      />
      {canCollect ? (
        <Tabs value={tab} onValueChange={(value: CounterTab) => setTab(value)}>
          {/* Spec 0016, AC-17: three tabs wrap on a phone, so the Refunds due count stays in view. */}
          <TabsList aria-label={t("tabs.label")} className="flex-wrap print:hidden">
            <TabsTrigger value="book">{t("tabs.book")}</TabsTrigger>
            <TabsTrigger value="collect">{t("tabs.collect")}</TabsTrigger>
            <TabsTrigger value="refunds">
              {refundsCount > 0 ? t("tabs.refundsCount", { count: refundsCount }) : t("tabs.refunds")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="book" keepMounted>
            {book}
          </TabsContent>
          <TabsContent value="collect" keepMounted>
            <CollectTab siteId={siteId} initialBookingId={initialBookingId} />
          </TabsContent>
          <TabsContent value="refunds" keepMounted>
            <RefundsTab siteId={siteId} />
          </TabsContent>
        </Tabs>
      ) : (
        book
      )}
    </>
  );
}

/** The selected hold: who and what, its token or Take token, Release, and its cash entry. */
function SelectedHold({
  siteId,
  holdId,
  row: selectedRow,
  canRelease,
  canDiscount,
  plotStatus,
  token,
  extendMinutes,
  onClose,
  onBooked,
  onTokenTaken,
  onRefunded,
}: {
  siteId: string;
  holdId: string;
  row?: QueueHold;
  canRelease: boolean;
  canDiscount: boolean;
  plotStatus: (plotId: string) => PlotStatus | undefined;
  /** Spec 0016, AC-4: the site's token and its hold length, when the site takes tokens and the caller may take one. */
  token: { amountPaise: bigint; holdMinutes: number } | null;
  /** Spec 0016, AC-6: the site's token length for a builder admin, who may extend up to now plus it; else null. */
  extendMinutes: number | null;
  onClose: () => void;
  onBooked: (result: Booked) => void;
  onTokenTaken: (result: TokenTaken) => void;
  /** Spec 0016, AC-7: staff released a token hold with Refund now; its receipt prints next. */
  onRefunded: (result: RefundPaid) => void;
}) {
  const t = useTranslations("counter");
  const tb = useTranslations("booking");
  const tAllocations = useTranslations("allocations");
  const trpc = useTRPC();
  // The row as it was when chosen: the entry stays put while staff type, even if the hold ends (AC-18).
  const [row, setRow] = useState<QueueHold | undefined>(selectedRow);
  // A hold opened by id (Open at counter, a walk in hold) is looked up by that id, wherever it sits
  // in the queue, and from then on kept like a chosen row. Spec 0016: the lookup always runs, for the deadline,
  // token, and extensions as they are now (`holds.changed` refetches it), and Postgres's clock.
  const lookup = useQuery(trpc.holds.listActive.queryOptions({ siteId, holdId }));
  const found = lookup.data?.holds[0];
  if (!row && found) setRow(found);
  const hold = row ?? found;
  const [releaseOpen, setReleaseOpen] = useState(false);
  // Spec 0015, AC-11: a hold naming a broker keeps them (shown read only); one with none may credit a live broker.
  const [chosenBroker, setChosenBroker] = useState<string | null>(null);
  const { brokers, brokerId } = usePlotBrokers(siteId, hold && !hold.broker ? hold.plot.id : null, chosenBroker);
  const queryClient = useQueryClient();
  const lengthText = useHoldLengthText();
  const tokenHintId = useId();
  // Spec 0016, AC-4: one per hold view, kept across retries, so a resent Take token never takes cash twice.
  const [tokenRef] = useState(() => crypto.randomUUID());
  const [tokenFailure, setTokenFailure] = useState<string | null>(null);
  const take = useMutation(trpc.holds.recordToken.mutationOptions());
  const takeToken = (held: QueueHold) => {
    setTokenFailure(null);
    take.mutate(
      { siteId, holdId: held.id, clientRef: tokenRef },
      {
        onSuccess: (result) => {
          void queryClient.invalidateQueries({ queryKey: trpc.holds.listActive.pathKey() });
          switch (result.outcome) {
            case "token_recorded":
              onTokenTaken({
                holdId: held.id,
                paymentId: result.payment.id,
                expiresAt: result.expiresAt,
                replayed: result.replayed,
                receipt: result.receipt,
              });
              return;
            case "token_exists":
              setTokenFailure(t("hold.tokenExists", { receipt: result.receiptNumber }));
              return;
            case "hold_not_active":
              setTokenFailure(t("hold.tokenHoldEnded", { number: result.plotNumber }));
              return;
            case "tokens_off":
              setTokenFailure(t("hold.tokensOff"));
              void queryClient.invalidateQueries({ queryKey: trpc.sites.profile.pathKey() });
          }
        },
        onError: (error) => {
          const reason = bookingErrorOf(error);
          if (reason) setTokenFailure(tb(BOOKING_ERROR_MESSAGE_KEYS[reason]));
          else
            toast.error(tb("errors.failed"), { action: { label: tb("errors.retry"), onClick: () => takeToken(held) } });
        },
      },
    );
  };

  if (!hold) {
    return lookup.isPending ? (
      <FormSkeleton label={t("hold.loading")} />
    ) : (
      <div className="flex flex-col gap-4">
        <DetailHeader title={t("idle.title")} description={t("hold.description")} onClose={onClose} />
        <p className="text-base text-muted-foreground">{t("hold.gone")}</p>
      </div>
    );
  }

  const plotStatusNow = plotStatus(hold.plot.id);
  // The deadline and token as the latest lookup has them, else as the row was chosen.
  const current = found ?? hold;

  return (
    <div className="flex flex-col gap-5">
      <DetailHeader
        title={t("hold.title", { number: hold.plot.number, name: hold.customer.name })}
        description={t("hold.description")}
        onClose={onClose}
      />
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl bg-muted px-4 py-3.5 xl:grid-cols-3">
        <Fact label={t("hold.buyer")}>{hold.customer.name}</Fact>
        <Fact label={t("hold.mobile")}>
          <span className="tabular-nums">{formatPhone(hold.customer.mobile)}</span>
        </Fact>
        <Fact label={tb("panel.status")}>
          <StatusBadge status={plotStatusNow ?? "held"} className="mt-0.5" />
        </Fact>
        <Fact label={t("hold.heldSince")}>
          <DateTimeText value={hold.createdAt} />
        </Fact>
        <Fact label={t("hold.heldBy")}>
          {hold.heldByCustomer ? t("hold.heldByBuyer") : (hold.heldBy.name ?? t("hold.heldByUnknown"))}
        </Fact>
        <PlotSize siteId={siteId} plotId={hold.plot.id} />
        {hold.broker ? (
          <Fact label={tAllocations("counter.broker")}>{hold.broker.name ?? tAllocations("summary.aBroker")}</Fact>
        ) : null}
      </dl>
      <HoldDeadline
        siteId={siteId}
        hold={{ id: hold.id, plotNumber: hold.plot.number, expiresAt: current.expiresAt }}
        clock={lookup.data ? { now: lookup.data.now, receivedAt: lookup.dataUpdatedAt } : null}
        extensions={found?.extensions ?? []}
        extendMinutes={extendMinutes}
      />
      {current.token ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success-surface px-4 py-3">
          <p className="flex items-center gap-2 text-base text-success-text">
            <ReceiptIndianRupeeIcon aria-hidden="true" className="size-5 shrink-0" />
            <span>
              <span className="font-semibold">{t("hold.token")}</span>{" "}
              <span className="tabular-nums">
                {t("hold.tokenValue", {
                  amount: formatMoney(current.token.amountPaise),
                  receipt: current.token.receiptNumber ?? "",
                })}
              </span>
            </span>
          </p>
          <Link
            href={`/sites/${siteId}/receipts/${current.token.paymentId}` as Route}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {t("hold.reprintToken")}
          </Link>
        </div>
      ) : token ? (
        <div className="flex flex-col items-start gap-2">
          <Button
            variant="outline"
            loading={take.isPending}
            aria-describedby={tokenHintId}
            onClick={() => takeToken(hold)}
          >
            {take.isPending ? (
              t("hold.takingToken")
            ) : (
              <>
                <HandCoinsIcon data-icon="inline-start" aria-hidden="true" />
                {t("hold.takeToken", { amount: formatMoney(token.amountPaise) })}
              </>
            )}
          </Button>
          <p id={tokenHintId} className="text-sm text-muted-foreground">
            {t("hold.takeTokenHint", { length: lengthText(token.holdMinutes) })}
          </p>
        </div>
      ) : null}
      {tokenFailure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{tokenFailure}</AlertDescription>
        </Alert>
      ) : null}
      {canRelease ? (
        <div>
          <Button variant="outline" onClick={() => setReleaseOpen(true)}>
            {t("hold.release")}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col gap-5 border-t pt-5">
        <BrokerField brokers={brokers} value={brokerId} onChange={setChosenBroker} />
        <CashEntry
          siteId={siteId}
          plot={hold.plot}
          buyer={{ name: hold.customer.name, mobile: hold.customer.mobile }}
          source={{ kind: "hold", holdId: hold.id }}
          plotStatus={plotStatusNow}
          canDiscount={canDiscount}
          brokerId={brokerId}
          onBooked={onBooked}
        />
      </div>
      <ReleaseHoldDialog
        siteId={siteId}
        hold={{
          id: hold.id,
          plotNumber: hold.plot.number,
          restoreStatus: hold.restoreStatus,
          tokenPaise: current.token?.amountPaise,
        }}
        mode="staff"
        open={releaseOpen}
        onOpenChange={setReleaseOpen}
        onReleased={(refund) => (refund ? onRefunded(refund) : onClose())}
      />
    </div>
  );
}

/** The plot's size and area, from the board's plot list (shared through the query cache). */
function PlotSize({ siteId, plotId }: { siteId: string; plotId: string }) {
  const t = useTranslations("counter");
  const tb = useTranslations("booking");
  const trpc = useTRPC();
  const plots = useQuery(trpc.plots.list.queryOptions({ siteId }));
  const plot = plots.data?.plots.find((candidate) => candidate.id === plotId);
  if (!plot) return null;
  return (
    <>
      {plot.widthFt !== null && plot.depthFt !== null ? (
        <Fact label={t("hold.size")}>
          <span className="tabular-nums">{tb("plotSize", { width: plot.widthFt, depth: plot.depthFt })}</span>
        </Fact>
      ) : null}
      <Fact label={t("hold.area")}>
        <AreaText sqFt={plot.areaSqft} />
      </Fact>
    </>
  );
}
