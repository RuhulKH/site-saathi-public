"use client";

import { formatDateTime, formatMoney } from "@site-saathi/i18n/format";
import { ReceiptIndianRupeeIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { HeldForLine } from "@/components/domain/time-left";
import type { ServerClock } from "@/lib/use-server-now";

type HeldPlot = {
  customer: { name: string };
  expiresAt: Date;
  token: { amountPaise: bigint; receiptNumber: string | null } | null;
};

/**
 * A held plot as admins, staff, and land owners read it in the plot panel (spec 0016, AC-13): who it is held for with
 * the time left, when it ends in India time, and its token. Never on plot events: it comes from `holds.listActive`.
 */
export function HeldSummary({ hold, clock }: { hold: HeldPlot; clock: ServerClock | null }) {
  const t = useTranslations("holds");
  return (
    <div className="flex flex-col gap-1">
      <HeldForLine text={t("heldFor", { buyer: hold.customer.name })} expiresAt={hold.expiresAt} clock={clock} />
      <p className="text-sm text-muted-foreground">{t("heldUntil", { time: formatDateTime(hold.expiresAt) })}</p>
      {hold.token ? (
        <p className="flex items-center gap-2 text-sm font-medium text-success-text">
          <ReceiptIndianRupeeIcon aria-hidden="true" className="size-4 shrink-0" />
          {t("token", { amount: formatMoney(hold.token.amountPaise), receipt: hold.token.receiptNumber ?? "" })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A broker's own holds with the time left on each (spec 0016, AC-13), shown with the Held by me filter, since a plot
 * tile has no room for a countdown.
 */
export function BrokerHoldsList({
  holds,
  clock,
}: {
  holds: readonly { id: string; plotNumber: string; buyerName: string; expiresAt: Date }[];
  clock: ServerClock | null;
}) {
  const t = useTranslations("holds");
  if (holds.length === 0) return null;
  return (
    <section aria-labelledby="broker-holds" className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-card">
      <h2 id="broker-holds" className="text-base font-semibold text-heading">
        {t("yourHolds")}
      </h2>
      <ul className="flex flex-col gap-1.5">
        {holds.map((hold) => (
          <li key={hold.id}>
            <HeldForLine
              text={t("yourHoldRow", { plot: hold.plotNumber, buyer: hold.buyerName })}
              expiresAt={hold.expiresAt}
              clock={clock}
              className="text-sm"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
