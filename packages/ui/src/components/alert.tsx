import { cn } from "@site-saathi/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

/** Callouts. Pass an icon as the first child; feedback variants never rely on color alone. */
const alertVariants = cva(
  "group/alert relative grid w-full gap-1 rounded-xl border px-4 py-3.5 text-left text-base has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-16 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-3 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive:
          "border-destructive/30 bg-destructive-surface text-destructive-text *:data-[slot=alert-description]:text-destructive-text *:data-[slot=alert-title]:text-destructive-text",
        warning:
          "border-warning bg-warning-surface text-warning-text *:data-[slot=alert-description]:text-warning-text *:data-[slot=alert-title]:text-heading",
        success:
          "border-success/30 bg-success-surface text-success-text *:data-[slot=alert-description]:text-success-text *:data-[slot=alert-title]:text-success-text",
        info: "border-info/30 bg-info-surface text-info-text *:data-[slot=alert-description]:text-info-text *:data-[slot=alert-title]:text-info-text",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Alert({
  className,
  variant,
  role = "alert",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return <div data-slot="alert" role={role} className={cn(alertVariants({ variant }), className)} {...props} />;
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "font-semibold text-heading group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3",
        className,
      )}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-base text-balance text-muted-foreground group-has-[>svg]/alert:col-start-2 md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_p:not(:last-child)]:mb-2",
        className,
      )}
      {...props}
    />
  );
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-action" className={cn("absolute top-1 right-1", className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription, AlertAction };
