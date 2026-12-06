"use client";

import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import * as React from "react";
import { type ExternalToast, toast as sonnerToast, Toaster as Sonner, type ToasterProps } from "sonner";

const TABLET = "(min-width: 48rem)";
// `--app-bottom-bar` is the phone bottom bar's height, set in `globals.css` only while the app
// shell shows one, so toasts clear it in the app and sit low on screens without it.
const ABOVE_BOTTOM_BAR = "calc(var(--app-bottom-bar, 0px) + 1rem)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia(TABLET);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * Toasts: bottom center above the bottom bar on phones, top right from 768px; always light;
 * polite announcements. They close after 5 seconds, except errors, which stay until dismissed.
 * Toasts only appear after an interaction, so reading the viewport here causes no server mismatch.
 */
function Toaster({
  closeLabel,
  containerLabel,
  ...props
}: ToasterProps & { closeLabel: string; containerLabel: string }) {
  const isTablet = React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(TABLET).matches,
    () => false,
  );

  return (
    <Sonner
      theme="light"
      position={isTablet ? "top-right" : "bottom-center"}
      offset={isTablet ? 24 : { bottom: ABOVE_BOTTOM_BAR }}
      mobileOffset={{ bottom: ABOVE_BOTTOM_BAR, left: 16, right: 16 }}
      duration={5000}
      closeButton
      containerAriaLabel={containerLabel}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-5 text-success-text" />,
        info: <InfoIcon className="size-5 text-info-text" />,
        warning: <TriangleAlertIcon className="size-5 text-warning-text" />,
        error: <OctagonXIcon className="size-5 text-destructive-text" />,
        loading: <Loader2Icon className="size-5 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--heading)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius-xl)",
          "--width": "24rem",
        } as React.CSSProperties
      }
      toastOptions={{
        closeButtonAriaLabel: closeLabel,
        classNames: {
          toast: "toast font-sans text-base shadow-overlay gap-3",
          title: "font-semibold",
          description: "text-sm text-muted-foreground",
        },
      }}
      {...props}
    />
  );
}

/** `toast` from sonner, except errors stay until dismissed. Import it from here, not from sonner. */
const toast = Object.assign((...args: Parameters<typeof sonnerToast>) => sonnerToast(...args), sonnerToast, {
  error: (message: Parameters<typeof sonnerToast.error>[0], data?: ExternalToast) =>
    sonnerToast.error(message, { duration: Number.POSITIVE_INFINITY, ...data }),
});

export { Toaster, toast };
