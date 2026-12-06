import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "@site-saathi/ui/lib/utils";
import * as React from "react";

const inputClasses =
  "focus-ring h-hit w-full min-w-0 rounded-lg border border-input bg-card px-3.5 text-base text-heading transition-colors file:inline-flex file:h-8 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-heading placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60 aria-invalid:border-2 aria-invalid:border-destructive aria-invalid:px-[13px]";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return <InputPrimitive type={type} data-slot="input" className={cn(inputClasses, className)} {...props} />;
}

export { Input, inputClasses };
