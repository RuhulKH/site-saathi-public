"use client";

import { formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Field, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@site-saathi/ui/components/table";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CircleAlertIcon, CircleCheckIcon, SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { MoneyText } from "@/components/domain/money-text";
import { CHANNEL_KEYS, KYC_BASIC_KEYS } from "@/i18n/launch-keys";
import { SEARCH_DEBOUNCE_MS, useDebounced } from "@/lib/use-debounced";
import { useTRPC } from "@/utils/trpc";

/**
 * The launch's registrations (spec 0018, AC-15): newest first, 50 at a time with Show more, searchable by name, mobile,
 * or registration number. A table from `md`, a card per registration below it. Opening one shows its sheet. The
 * screen refetches it on `registrations.changed`.
 */
export function RegistrationsList({
  siteId,
  launchId,
  onOpen,
}: {
  siteId: string;
  launchId: string;
  onOpen: (registrationId: string) => void;
}) {
  const t = useTranslations("launch.registrations");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const id = useId();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const list = useInfiniteQuery(
    trpc.registrations.list.infiniteQueryOptions(
      { siteId, launchId, q: q || undefined },
      { getNextPageParam: (page) => page.nextCursor ?? undefined },
    ),
  );
  const rows = list.data?.pages.flatMap((page) => page.rows) ?? [];
  const kycText = (missing: (keyof typeof KYC_BASIC_KEYS)[]) =>
    missing.length === 0
      ? t("kycComplete")
      : tl("kycBasics.missing", { items: missing.map((item) => tl(KYC_BASIC_KEYS[item])).join(", ") });

  return (
    <div className="flex flex-col gap-4">
      <Field className="max-w-md">
        <FieldLabel htmlFor={`${id}-search`}>{t("search")}</FieldLabel>
        <div className="relative">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id={`${id}-search`}
            type="search"
            value={query}
            placeholder={t("searchHint")}
            className="pl-9"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </Field>

      {list.isPending ? (
        <>
          <p role="status" className="sr-only">
            {t("loading")}
          </p>
          <Skeleton className="h-40 rounded-lg" />
        </>
      ) : list.isError ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col items-start gap-3">
            {t("failed")}
            <Button type="button" variant="outline" onClick={() => void list.refetch()}>
              {t("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <p role="status" className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
          {q ? t("noResults", { q }) : t("empty")}
        </p>
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t("columns.number")}</TableHead>
                  <TableHead scope="col">{t("columns.buyer")}</TableHead>
                  <TableHead scope="col">{t("columns.channel")}</TableHead>
                  <TableHead scope="col">{t("columns.kyc")}</TableHead>
                  <TableHead scope="col">{t("columns.selections")}</TableHead>
                  <TableHead scope="col" className="text-right">
                    {t("columns.fees")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Button
                        type="button"
                        variant="link"
                        className="h-auto px-0 font-semibold tabular-nums"
                        aria-label={t("open", { number: row.number })}
                        onClick={() => onOpen(row.id)}
                      >
                        {row.number}
                      </Button>
                    </TableCell>
                    <TableCell>
                      <span className="block font-medium text-heading">{row.customer.name}</span>
                      <span className="block text-sm text-muted-foreground tabular-nums">
                        {formatPhone(row.customer.mobile)}
                      </span>
                    </TableCell>
                    <TableCell>{tl(CHANNEL_KEYS[row.channel])}</TableCell>
                    <TableCell>
                      <span className="flex items-center gap-1.5">
                        {row.kycMissing.length === 0 ? (
                          <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0 text-success-text" />
                        ) : (
                          <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning-text" />
                        )}
                        {kycText(row.kycMissing)}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {t("selectionsValue", { allowed: row.selectionsAllowed, used: row.selectionsUsed })}
                    </TableCell>
                    <TableCell className="text-right">
                      <MoneyText paise={row.feesPaise} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden">
            {rows.map((row) => (
              <li key={row.id}>
                {/* Named by its own text, so the name holds everything the card shows (WCAG 2.5.3). */}
                <button
                  type="button"
                  onClick={() => onOpen(row.id)}
                  className="focus-ring flex w-full flex-col gap-1 rounded-lg border bg-card p-4 text-left"
                >
                  <span className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-heading tabular-nums">{row.number}</span>
                    <MoneyText paise={row.feesPaise} className="text-sm" />
                  </span>
                  <span className="font-medium text-heading">{row.customer.name}</span>
                  <span className="text-sm text-muted-foreground tabular-nums">{formatPhone(row.customer.mobile)}</span>
                  <span className="text-sm text-muted-foreground">{kycText(row.kycMissing)}</span>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {t("selectionsValue", { allowed: row.selectionsAllowed, used: row.selectionsUsed })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {list.hasNextPage ? (
            <div>
              <Button
                type="button"
                variant="outline"
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {t("loadMore")}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
