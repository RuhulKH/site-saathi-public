"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "@site-saathi/ui/lib/utils";

/**
 * A 28 by 48 track with a 48px tall hit area; the off track uses `input` so it reaches 3:1. Swipe ignored, like
 * `RadioGroupItem`: inside a `Sheet` (Base UI's Drawer) a press on this `span role="switch"` would otherwise start a
 * swipe, which cancels the click, so a mouse could never flip it.
 */
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-base-ui-swipe-ignore=""
      className={cn(
        "peer group/switch hit-area focus-ring inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors aria-invalid:ring-2 aria-invalid:ring-destructive data-checked:bg-primary data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-6 rounded-full bg-card shadow-card transition-transform data-checked:translate-x-5 data-unchecked:translate-x-0"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
