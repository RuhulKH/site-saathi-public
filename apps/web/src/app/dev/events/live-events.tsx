"use client";

import type { SiteEvent } from "@site-saathi/api/lib/events";
import { Field, FieldDescription, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useSiteEvents } from "@/lib/site-events";

type Received = SiteEvent & { receivedAt: string };

export function LiveEvents() {
  const t = useTranslations("dev.events");
  const [siteId, setSiteId] = useState("");
  const [events, setEvents] = useState<Received[]>([]);
  const [syncs, setSyncs] = useState<string[]>([]);

  useSiteEvents(siteId || null, {
    onEvent: (event) =>
      setEvents((current) => [{ ...event, receivedAt: new Date().toISOString() }, ...current].slice(0, 50)),
    onSync: () => setSyncs((current) => [new Date().toISOString(), ...current].slice(0, 20)),
  });

  return (
    <main id="main" className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-4 py-8">
      <h1 className="text-2xl font-bold tracking-tight">{t("title")}</h1>
      <Field>
        <FieldLabel htmlFor="site-id">{t("siteId")}</FieldLabel>
        <Input
          id="site-id"
          value={siteId}
          onChange={(e) => setSiteId(e.target.value.trim())}
          aria-describedby="site-id-hint"
        />
        <FieldDescription id="site-id-hint">
          {t.rich("instructions", {
            siteId: siteId || t("siteIdPlaceholder"),
            code: (chunks) => <code className="rounded bg-muted px-1 py-0.5 text-heading">{chunks}</code>,
          })}
        </FieldDescription>
      </Field>
      <section aria-labelledby="syncs-heading" className="flex flex-col gap-2">
        <h2 id="syncs-heading" className="text-lg font-semibold">
          {t("syncs", { count: syncs.length })}
        </h2>
        <ul className="text-sm tabular-nums">
          {syncs.map((at) => (
            <li key={at}>{at}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="events-heading" className="flex flex-col gap-2">
        <h2 id="events-heading" className="text-lg font-semibold">
          {t("received", { count: events.length })}
        </h2>
        <ul className="flex flex-col gap-1 font-mono text-sm">
          {events.map((event) => (
            <li key={`${event.at}-${event.receivedAt}`}>
              {t("eventLine", { receivedAt: event.receivedAt, type: event.type, at: event.at })}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
