"use client";

import { ACTIONS, modeFor, type Action, type Mode, type Role } from "@site-saathi/api/access/policy";
import { AppShell } from "@site-saathi/ui/components/app-shell";
import { Card, CardContent, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Wordmark } from "@site-saathi/ui/components/wordmark";
import {
  ChartColumnIcon,
  BriefcaseIcon,
  IndianRupeeIcon,
  LayoutDashboardIcon,
  MapIcon,
  ReceiptIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { AmountDisplay } from "@/components/domain/amount-display";
import { StatusLegend } from "@/components/domain/status-legend";
import { BrandMark } from "@/components/shell/app-frame";
import { navItemsFor } from "@/components/shell/nav-config";

import { SAMPLE_COUNTS } from "../sample-data";

// A sample nav config with more items than the bottom bar holds; each item shows by its action.
const SAMPLE_ITEMS = [
  { id: "dashboard", labelKey: "items.dashboard", icon: LayoutDashboardIcon, action: "site.view" },
  { id: "map", labelKey: "items.map", icon: MapIcon, action: "map.view" },
  { id: "bookings", labelKey: "items.bookings", icon: ReceiptIcon, action: "booking.view" },
  { id: "buyers", labelKey: "items.buyers", icon: UsersIcon, action: "customer.lookup_by_mobile" },
  { id: "collections", labelKey: "items.collections", icon: IndianRupeeIcon, action: "report.collections" },
  { id: "brokers", labelKey: "items.brokers", icon: BriefcaseIcon, action: "plot.assign_broker" },
  { id: "reports", labelKey: "items.reports", icon: ChartColumnIcon, action: "report.sales" },
  { id: "settings", labelKey: "items.settings", icon: SettingsIcon, action: "site.edit" },
] as const satisfies readonly { id: string; labelKey: string; icon: unknown; action: Action }[];

/** Every action's mode for one role, or every action allowed when no role is picked. */
function actionsFor(role: Role | null): Record<Action, Mode> {
  return Object.fromEntries(ACTIONS.map((action) => [action, role ? modeFor([role], action).mode : "all"])) as Record<
    Action,
    Mode
  >;
}

/** The shell with a sample nav. Without children it shows a small dashboard as content. */
export function ShellDemo({ role, children }: { role: Role | null; children?: React.ReactNode }) {
  const t = useTranslations("dev.shell");
  const nav = useTranslations("nav");
  const common = useTranslations("common");
  const money = useTranslations("money");

  const items = navItemsFor(SAMPLE_ITEMS, actionsFor(role)).map((item, index) => ({
    id: item.id,
    label: t(item.labelKey),
    href: `#${item.id}`,
    icon: item.icon,
    active: index === 0,
  }));

  return (
    <AppShell
      items={items}
      brand={<Wordmark />}
      brandMark={<BrandMark />}
      labels={{
        skipToContent: common("skipToContent"),
        navigation: nav("navigation"),
        more: nav("more"),
        close: common("close"),
      }}
    >
      {children ?? (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{t("demoTitle")}</h1>
            <p className="text-base text-muted-foreground">{t("demoDescription")}</p>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>{t("demoCard")}</CardTitle>
            </CardHeader>
            <CardContent>
              <AmountDisplay paise={8_40_00_000_00n} caption={money("cashReceived")} />
            </CardContent>
          </Card>
          <StatusLegend counts={SAMPLE_COUNTS} className="rounded-xl border bg-card p-4" />
        </div>
      )}
    </AppShell>
  );
}
