"use client";

import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cn } from "@site-saathi/ui/lib/utils";

/**
 * A segmented control: one pressed item at a time by default (Map | List). Arrow keys move between
 * items; the pressed item is navy, the checked state's color, so it never relies on a tint alone.
 */
function ToggleGroup({ className, ...props }: ToggleGroupPrimitive.Props) {
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      className={cn("flex w-fit items-center gap-1 rounded-lg border border-input bg-card p-1", className)}
      {...props}
    />
  );
}

/** One item: 40px tall with a 48px hit area, like `Button size="sm"`. */
function ToggleGroupItem({ className, ...props }: TogglePrimitive.Props) {
  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      className={cn(
        "hit-area focus-ring inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-2 rounded-md px-3.5 text-sm font-semibold whitespace-nowrap text-heading transition-colors select-none hover:bg-muted disabled:pointer-events-none disabled:opacity-50 data-pressed:bg-primary data-pressed:text-primary-foreground data-pressed:hover:bg-primary-hover [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
