"use client";

import type { CheckContext } from "@site-saathi/api/modules/maps/checks";
import type { MapDoc } from "@site-saathi/api/modules/maps/doc";
import { useEffect, useRef, useState } from "react";

import type { ChecksRequest, ChecksResponse } from "./checks.worker";
import { analyseDraft, type DraftAnalysis, type ReviewNotes } from "./draft-analysis";

/** Checks wait this long after the last change, then run (AC-11: the tab updates within 1 second). */
export const CHECKS_DEBOUNCE_MS = 300;

/**
 * The Checks tab's report (spec 0007, `checks.worker.ts`) and the Review tab's groups (spec 0008, AC-11): worked
 * out in a Web Worker, 300 ms after the last change to the document or the live plots. Only the newest answer is
 * kept. Where workers are not available (tests), they run on the main thread instead.
 */
export function useDraftAnalysis(doc: MapDoc, context: CheckContext, notes: ReviewNotes): DraftAnalysis {
  const [analysis, setAnalysis] = useState<DraftAnalysis>(() => analyseDraft(doc, context, notes));
  const worker = useRef<Worker | null>(null);
  const latest = useRef(0);
  const pending = useRef<Omit<ChecksRequest, "id"> | null>(null);

  useEffect(() => {
    if (typeof Worker === "undefined") return;
    const created = new Worker(new URL("./checks.worker.ts", import.meta.url), { type: "module" });
    created.onmessage = (event: MessageEvent<ChecksResponse>) => {
      if (event.data.id === latest.current) setAnalysis(event.data.analysis);
    };
    // A worker that fails to start or throws: run on the main thread from then on, starting with the
    // request it never answered.
    created.onerror = () => {
      created.terminate();
      worker.current = null;
      if (pending.current)
        setAnalysis(analyseDraft(pending.current.doc, pending.current.context, pending.current.notes));
    };
    worker.current = created;
    return () => {
      created.terminate();
      worker.current = null;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      const id = ++latest.current;
      pending.current = { doc, context, notes };
      if (worker.current) worker.current.postMessage({ id, doc, context, notes } satisfies ChecksRequest);
      else setAnalysis(analyseDraft(doc, context, notes));
    }, CHECKS_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [doc, context, notes]);

  return analysis;
}
