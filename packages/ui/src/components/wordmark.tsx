import { cn } from "@site-saathi/ui/lib/utils";
import { LandPlotIcon } from "lucide-react";

/**
 * The SiteSaathi wordmark: text until a logo exists. The brand name is the one string allowed
 * outside message files. It takes its color from `--heading`, so it turns white on navy.
 */
function Wordmark({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="wordmark"
      className={cn("inline-flex items-center gap-2.5 text-xl font-bold tracking-tight text-heading", className)}
      {...props}
    >
      <span
        aria-hidden="true"
        className="inline-flex size-8 items-center justify-center rounded-lg bg-warning text-warning-foreground"
      >
        <LandPlotIcon className="size-5" />
      </span>
      SiteSaathi
    </span>
  );
}

export { Wordmark };
