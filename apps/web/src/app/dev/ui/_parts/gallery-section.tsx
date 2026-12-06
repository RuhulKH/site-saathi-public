import { cn } from "@site-saathi/ui/lib/utils";

/** A gallery section: an anchored `h2`, an optional line of context, then the specimens. */
export function GallerySection({
  id,
  title,
  description,
  children,
  className,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={cn("flex scroll-mt-6 flex-col gap-6", className)}>
      <header className="flex flex-col gap-1 border-b pb-3">
        <h2 id={`${id}-title`} className="text-2xl font-bold tracking-tight">
          {title}
        </h2>
        {description ? <p className="max-w-3xl text-base text-muted-foreground">{description}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** A labeled specimen block inside a section. */
export function Specimen({
  title,
  children,
  className,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-3", className)}>
      <h3 className="text-lg font-semibold">{title}</h3>
      {children}
    </div>
  );
}

/** A small caption naming the state shown in a panel. */
export function StateLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-sm font-semibold text-muted-foreground">{children}</p>;
}
