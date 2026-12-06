"use client";

import { useState } from "react";

import { AuditHistoryCard } from "@/components/domain/audit-history";

import { SAMPLE_HISTORY_PAGES, SAMPLE_HISTORY_RECORD } from "../sample-data";

export type PreviewState = "ready" | "loading" | "empty" | "error";

/** The history card on sample pages; "Load more" reveals the second page after a short pause. */
export function HistoryPreview({ state }: { state: PreviewState }) {
  const [pages, setPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const entries = state === "empty" ? [] : SAMPLE_HISTORY_PAGES.slice(0, pages).flat();

  return (
    <AuditHistoryCard
      record={state === "loading" || state === "error" ? undefined : SAMPLE_HISTORY_RECORD}
      entries={state === "ready" || state === "empty" ? entries : []}
      status={state === "loading" ? "loading" : state === "error" ? "error" : "ready"}
      hasMore={state === "ready" && pages < SAMPLE_HISTORY_PAGES.length}
      loadingMore={loadingMore}
      onLoadMore={() => {
        setLoadingMore(true);
        setTimeout(() => {
          setPages((count) => count + 1);
          setLoadingMore(false);
        }, 600);
      }}
      onRetry={() => {}}
    />
  );
}
