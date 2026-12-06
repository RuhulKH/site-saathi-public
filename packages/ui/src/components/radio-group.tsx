"use client";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { cn } from "@site-saathi/ui/lib/utils";

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return <RadioGroupPrimitive data-slot="radio-group" className={cn("grid w-full gap-1", className)} {...props} />;
}

/**
 * A 20px circle with a 48px hit area; in a horizontal `Field` the whole label row is clickable. Swipe ignored: inside
 * a `Sheet` (Base UI's Drawer) a press on this `span role="radio"` would otherwise start a swipe, which cancels the
 * click, so a mouse could never pick it.
 */
function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      data-base-ui-swipe-ignore=""
      className={cn(
        "group/radio-group-item peer hit-area focus-ring flex aspect-square size-5 shrink-0 rounded-full border-2 border-input bg-card disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive data-checked:border-primary data-checked:bg-primary",
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-full items-center justify-center"
      >
        <span className="size-2 rounded-full bg-primary-foreground" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
