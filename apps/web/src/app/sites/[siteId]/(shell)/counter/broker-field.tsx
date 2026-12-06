"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { Field, FieldDescription, FieldLabel } from "@site-saathi/ui/components/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { useTRPC } from "@/utils/trpc";

type PlotBroker = inferRouterOutputs<AppRouter>["allocations"]["list"]["allocations"][number];

/** The Broker field's "No broker" choice. */
const NO_BROKER = "none";

/**
 * A plot's live brokers for the counter's Broker field (spec 0015, AC-11), and the chosen one while they are still
 * listed: a broker who lost the plot since it was chosen reads as No broker, and the save sends no one.
 */
export function usePlotBrokers(siteId: string, plotId: string | null, chosen: string | null) {
  const trpc = useTRPC();
  const allocations = useQuery(trpc.allocations.list.queryOptions({ siteId }));
  const brokers = plotId ? (allocations.data?.allocations ?? []).filter((row) => row.plotId === plotId) : [];
  const brokerId = chosen !== null && brokers.some((row) => row.brokerId === chosen) ? chosen : null;
  return { brokers, brokerId };
}

/**
 * The counter's optional Broker field (spec 0015, AC-11): "No broker" first, then only the plot's live brokers (its
 * exclusive broker, or its sharing brokers). Nothing for a pool plot. The server checks the broker is still live on
 * the plot when it saves (`broker_not_on_plot`).
 */
export function BrokerField({
  brokers,
  value,
  onChange,
}: {
  brokers: readonly PlotBroker[];
  /** The chosen broker, from `usePlotBrokers`. */
  value: string | null;
  onChange: (brokerId: string | null) => void;
}) {
  const t = useTranslations("allocations");
  const id = useId();
  if (brokers.length === 0) return null;
  const label = (choice: string | null) =>
    choice === null || choice === NO_BROKER
      ? t("counter.noBroker")
      : (brokers.find((row) => row.brokerId === choice)?.brokerName ?? t("summary.aBroker"));

  return (
    <Field>
      <FieldLabel htmlFor={`${id}-broker`}>{t("counter.broker")}</FieldLabel>
      <Select
        value={value ?? NO_BROKER}
        onValueChange={(next) => onChange(next === NO_BROKER || next === null ? null : next)}
      >
        <SelectTrigger id={`${id}-broker`} className="w-full" aria-describedby={`${id}-broker-hint`}>
          <SelectValue>{label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_BROKER}>{t("counter.noBroker")}</SelectItem>
          {brokers.map((row) => (
            <SelectItem key={row.brokerId} value={row.brokerId}>
              {row.brokerName ?? t("summary.aBroker")}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription id={`${id}-broker-hint`}>{t("counter.brokerHint")}</FieldDescription>
    </Field>
  );
}
