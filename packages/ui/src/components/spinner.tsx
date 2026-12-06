import { cn } from "@site-saathi/ui/lib/utils";
import { Loader2Icon } from "lucide-react";

/**
 * Decorative by default: the surrounding control announces the busy state (a loading button
 * carries `aria-busy` and its loading label). Pass `label` when the spinner stands alone.
 */
function Spinner({ className, label, ...props }: React.ComponentProps<"svg"> & { label?: string }) {
  return (
    <Loader2Icon
      data-slot="spinner"
      {...(label ? { role: "status", "aria-label": label } : { "aria-hidden": true })}
      className={cn("size-5 animate-spin", className)}
      {...props}
    />
  );
}

export { Spinner };
