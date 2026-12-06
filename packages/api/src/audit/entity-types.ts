// The records with a History page (spec 0006; a site's, spec 0013). No server dependencies: the web app
// imports this file too, so the page and `audit.history` accept the same types.

export const HISTORY_ENTITY_TYPES = ["plot", "booking", "payment", "site"] as const;

export type HistoryEntityType = (typeof HISTORY_ENTITY_TYPES)[number];

export function isHistoryEntityType(value: unknown): value is HistoryEntityType {
  return typeof value === "string" && (HISTORY_ENTITY_TYPES as readonly string[]).includes(value);
}
