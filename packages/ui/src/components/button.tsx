import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { Spinner } from "@site-saathi/ui/components/spinner";
import { cn } from "@site-saathi/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

const buttonClasses = cva(
  "group/button focus-ring inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-transparent bg-clip-padding font-semibold whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-50 aria-busy:opacity-80 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary-hover",
        claim: "bg-claim text-claim-foreground hover:bg-claim-hover",
        secondary: "bg-secondary text-secondary-foreground hover:bg-border aria-expanded:bg-border",
        outline: "border-border bg-card text-heading hover:bg-muted aria-expanded:bg-muted",
        ghost: "text-heading hover:bg-muted aria-expanded:bg-muted",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive-hover",
        link: "text-primary underline underline-offset-4 hover:decoration-2",
      },
      size: {
        default: "h-hit px-5 text-base has-data-[icon=inline-end]:pr-4 has-data-[icon=inline-start]:pl-4",
        lg: "h-14 px-6 text-lg has-data-[icon=inline-end]:pr-5 has-data-[icon=inline-start]:pl-5",
        sm: "hit-area h-10 gap-1.5 px-3.5 text-sm has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3 [&_svg:not([class*='size-'])]:size-4",
        icon: "size-hit",
        "icon-sm": "hit-area size-10 [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/**
 * A button's classes, merged so a variant's border wins over the base `border-transparent`: a `Link` styled as a
 * button (`className={buttonVariants(...)}`) then looks exactly like `Button`.
 */
function buttonVariants(props?: Parameters<typeof buttonClasses>[0]): string {
  return cn(buttonClasses(props));
}

type ButtonProps = ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    /** Shows a spinner, keeps focus, and blocks presses. Pass the loading label as children. */
    loading?: boolean;
  };

function Button({
  className,
  variant = "default",
  size = "default",
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={buttonVariants({ variant, size, className })}
      disabled={disabled || loading}
      focusableWhenDisabled={loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Spinner data-icon="inline-start" /> : null}
      {children}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
