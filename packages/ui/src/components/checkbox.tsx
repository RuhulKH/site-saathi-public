"use client";

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { cn } from "@site-saathi/ui/lib/utils";
import { CheckIcon, MinusIcon } from "lucide-react";

/**
 * A 20px box with a 48px hit area; in a horizontal `Field` the whole label row is clickable. An
 * indeterminate box (a value that differs across a selection) shows a dash, never a tick.
 */
function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer hit-area focus-ring flex size-5 shrink-0 items-center justify-center rounded-md border-2 border-input bg-card transition-colors group-has-disabled/field:opacity-50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:text-primary-foreground",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="group/indicator grid place-content-center text-current transition-none [&>svg]:size-4"
      >
        <CheckIcon strokeWidth={3} className="group-data-indeterminate/indicator:hidden" />
        <MinusIcon strokeWidth={3} className="hidden group-data-indeterminate/indicator:block" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
