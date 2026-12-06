"use client";

import { Drawer as SheetPrimitive } from "@base-ui/react/drawer";
import { Button } from "@site-saathi/ui/components/button";
import { cn } from "@site-saathi/ui/lib/utils";
import { cva } from "class-variance-authority";
import { XIcon } from "lucide-react";
import * as React from "react";

/**
 * A modal sheet: focus stays inside, Escape and a swipe down close it, and the screen behind
 * stays visible under a scrim. Built on Base UI's Drawer for the swipe gesture.
 */
function Sheet({ swipeDirection = "down", ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" swipeDirection={swipeDirection} {...props} />;
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

// Bottom: a bottom sheet everywhere. Responsive (default): a bottom sheet under 768px and a side
// sheet from 768px, switched by CSS media queries so the server render matches.
const sheetPopupVariants = cva(
  "pointer-events-auto relative flex w-full flex-col overflow-y-auto overscroll-contain bg-popover text-base text-popover-foreground shadow-overlay outline-none transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-swiping:select-none data-swiping:duration-0 [transform:translateY(var(--drawer-swipe-movement-y))] data-ending-style:duration-[calc(var(--drawer-swipe-strength)*300ms)]",
  {
    variants: {
      side: {
        bottom:
          "max-h-[90svh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] data-ending-style:[transform:translateY(100%)] data-starting-style:[transform:translateY(100%)]",
        responsive:
          "max-h-[90svh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] data-ending-style:[transform:translateY(100%)] data-starting-style:[transform:translateY(100%)] md:h-full md:max-h-none md:max-w-md md:rounded-none md:border-t-0 md:border-l md:pb-0 md:data-ending-style:[transform:translateX(100%)] md:data-starting-style:[transform:translateX(100%)]",
      },
    },
    defaultVariants: {
      side: "responsive",
    },
  },
);

/** Pass `closeLabel` (from messages) to show the 48px close button. A `SheetTitle` is required. */
function SheetContent({
  className,
  children,
  side = "responsive",
  closeLabel,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "bottom" | "responsive";
  closeLabel?: string;
}) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Backdrop
        data-slot="sheet-overlay"
        className="fixed inset-0 z-50 min-h-dvh bg-heading opacity-[calc(0.4*(1-var(--drawer-swipe-progress)))] transition-opacity duration-300 data-swiping:duration-0 data-ending-style:opacity-0 data-starting-style:opacity-0"
      />
      <SheetPrimitive.Viewport
        data-slot="sheet-viewport"
        className={cn(
          "pointer-events-none fixed inset-0 z-50 flex items-end justify-center",
          side === "responsive" && "md:items-stretch md:justify-end",
        )}
      >
        <SheetPrimitive.Popup
          data-slot="sheet-content"
          data-side={side}
          className={cn(sheetPopupVariants({ side }), className)}
          {...props}
        >
          <div
            aria-hidden="true"
            className={cn(
              "mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-border",
              side === "responsive" && "md:hidden",
            )}
          />
          {children}
          {closeLabel ? (
            <SheetPrimitive.Close
              data-slot="sheet-close"
              aria-label={closeLabel}
              render={<Button variant="ghost" size="icon" className="absolute top-3 right-3" />}
            >
              <XIcon aria-hidden="true" />
            </SheetPrimitive.Close>
          ) : null}
        </SheetPrimitive.Popup>
      </SheetPrimitive.Viewport>
    </SheetPrimitive.Portal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="sheet-header" className={cn("flex flex-col gap-1 px-5 pt-4 pb-2 pr-16", className)} {...props} />
  );
}

function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-body" className={cn("flex flex-col gap-4 px-5 py-3", className)} {...props} />;
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-3 border-t px-5 py-4 md:flex-row md:justify-end", className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-xl leading-snug font-semibold text-heading", className)}
      {...props}
    />
  );
}

function SheetDescription({ className, ...props }: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-base text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
