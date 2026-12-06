import { cn } from "@site-saathi/ui/lib/utils";
import * as React from "react";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "focus-ring flex field-sizing-content min-h-24 w-full resize-none rounded-lg border border-input bg-card px-3.5 py-3 text-base text-heading transition-colors placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60 aria-invalid:border-2 aria-invalid:border-destructive aria-invalid:px-[13px] aria-invalid:py-[11px]",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
