"use client";

import { useEffect, useState } from "react";

/** How long a search box waits after the last key before it asks the server. */
export const SEARCH_DEBOUNCE_MS = 250;

/** The value once it has stopped changing for `ms`: a search box asks the server once the typing pauses. */
export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}
