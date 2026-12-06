"use client";

import { useSyncExternalStore } from "react";

/** The `md` breakpoint (Tailwind's 768px): sheets below it, dialogs from it. */
export const WIDE_QUERY = "(min-width: 768px)";

/**
 * Whether a media query matches now, following it as the window changes. False on the server and in the first
 * client render, so hydration matches; a browser with no `matchMedia` (jsdom) reads as false too.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener("change", onChange);
      return () => list?.removeEventListener("change", onChange);
    },
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}
