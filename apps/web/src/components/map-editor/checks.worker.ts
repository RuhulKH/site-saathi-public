// "use client" keeps varlock's Next.js loader from prepending its server env init, which throws in a
// worker (no window, so varlock does not see a browser). Nothing here reads the environment.
"use client";

// Spec 0007, Editor architecture: the checks run off the main thread, so drawing never waits on them. The
// review groups (spec 0008, AC-11) are worked out beside them from the same document.
import type { CheckContext } from "@site-saathi/api/modules/maps/checks";
import type { MapDoc } from "@site-saathi/api/modules/maps/doc";

import { analyseDraft, type DraftAnalysis, type ReviewNotes } from "./draft-analysis";

export type ChecksRequest = { id: number; doc: MapDoc; context: CheckContext; notes: ReviewNotes };
export type ChecksResponse = { id: number; analysis: DraftAnalysis };

// The app compiles with the DOM library, not the worker one, so the worker's own scope is typed here.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ChecksRequest>) => void) | null;
  postMessage(message: ChecksResponse): void;
};

scope.onmessage = (event) => {
  const { id, doc, context, notes } = event.data;
  scope.postMessage({ id, analysis: analyseDraft(doc, context, notes) });
};
