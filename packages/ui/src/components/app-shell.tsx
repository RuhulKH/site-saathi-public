"use client";

import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@site-saathi/ui/components/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@site-saathi/ui/components/tooltip";
import { cn } from "@site-saathi/ui/lib/utils";
import { EllipsisIcon } from "lucide-react";
import * as React from "react";

export type AppShellNavItem = {
  id: string;
  /** Visible label and accessible name (from messages). */
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  /**
   * A count to act on (open requests to decide): the number shows beside the item, and `label` (from messages, such
   * as "2 requests to decide") joins its accessible name. Leave it out, or at 0, for no badge.
   */
  badge?: { count: number; label: string };
};

type LinkProps = {
  href: string;
  className?: string;
  "aria-current"?: "page";
  "aria-label"?: string;
  children?: React.ReactNode;
  onClick?: () => void;
};

type AppShellProps = {
  items: AppShellNavItem[];
  /** The app's link component (Next's `Link`); a plain anchor by default. */
  linkComponent?: React.ComponentType<LinkProps>;
  /** The wordmark, shown in the sidebar and on phones. */
  brand: React.ReactNode;
  /** A compact brand mark for the top of the icon rail. */
  brandMark: React.ReactNode;
  /** Right side of the top bar, for example the user menu. */
  headerActions?: React.ReactNode;
  labels: { skipToContent: string; navigation: string; more: string; close: string };
  children: React.ReactNode;
};

const BOTTOM_BAR_MAX = 5;

function DefaultLink(props: LinkProps) {
  // eslint-disable-next-line jsx-a11y/anchor-has-content -- the content comes in through props
  return <a {...props} />;
}

const hasBadge = (badge: AppShellNavItem["badge"]): badge is NonNullable<AppShellNavItem["badge"]> =>
  badge !== undefined && badge.count > 0;

/** The item's count as digits, hidden from screen readers: `BadgeWords` says it, after the label. */
function BadgeCount({ badge, className }: { badge: AppShellNavItem["badge"]; className?: string }) {
  if (!hasBadge(badge)) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground tabular-nums",
        className,
      )}
    >
      {badge.count > 99 ? "99+" : badge.count}
    </span>
  );
}

/** The count in words, for the item's accessible name. */
function BadgeWords({ badge }: { badge: AppShellNavItem["badge"] }) {
  // The space sits outside the span: name calculation trims text inside a child element.
  return hasBadge(badge) ? (
    <>
      {" "}
      <span className="sr-only">{badge.label}</span>
    </>
  ) : null;
}

/**
 * The signed in frame: a bottom bar under 768px (at most five items, the rest in a "More" sheet),
 * an icon rail from 768px to 1279px, and the navy sidebar from 1280px. CSS media queries switch
 * the layouts, so the server render already matches. Every item's label is its accessible name.
 */
function AppShell({
  items,
  linkComponent: Link = DefaultLink,
  brand,
  brandMark,
  headerActions,
  labels,
  children,
}: AppShellProps) {
  const [moreOpen, setMoreOpen] = React.useState(false);
  const overflow = items.length > BOTTOM_BAR_MAX;
  const barItems = overflow ? items.slice(0, BOTTOM_BAR_MAX - 1) : items;
  const moreItems = overflow ? items.slice(BOTTOM_BAR_MAX - 1) : [];
  const moreActive = moreItems.some((item) => item.active);

  return (
    <div data-slot="app-shell" className="min-h-svh bg-background print:min-h-0">
      <a
        href="#main"
        className="focus-ring sr-only z-[60] rounded-lg bg-primary px-4 py-3 font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {labels.skipToContent}
      </a>

      {/* Desktop: the navy sidebar, always expanded. */}
      <aside
        data-surface="navy"
        className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col gap-6 px-4 py-6 xl:flex print:hidden"
      >
        <div className="px-2">{brand}</div>
        <nav aria-label={labels.navigation}>
          <ul className="flex flex-col gap-1">
            {items.map(({ id, label, href, icon: Icon, active, badge }) => (
              <li key={id}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "focus-ring flex h-hit items-center gap-3 rounded-lg px-3 text-base font-medium transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                    active && "bg-sidebar-accent font-semibold text-sidebar-accent-foreground",
                  )}
                >
                  <Icon className="size-5 shrink-0" />
                  <span className="truncate">{label}</span>
                  <BadgeCount badge={badge} className="ml-auto bg-sidebar-primary text-primary" />
                  <BadgeWords badge={badge} />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      {/* Tablet: the icon rail, with a tooltip and an accessible name per icon. */}
      <TooltipProvider>
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-20 flex-col items-center gap-6 border-r bg-card py-5 md:flex xl:hidden print:hidden">
          {brandMark}
          <nav aria-label={labels.navigation}>
            <ul className="flex flex-col items-center gap-2">
              {items.map(({ id, label, href, icon: Icon, active, badge }) => (
                <li key={id}>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Link
                          href={href}
                          aria-label={hasBadge(badge) ? `${label}, ${badge.label}` : label}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "focus-ring relative flex size-12 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-heading",
                            active && "bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground",
                          )}
                        />
                      }
                    >
                      <Icon className="size-6" />
                      <BadgeCount badge={badge} className="absolute top-0.5 right-0.5 px-1" />
                    </TooltipTrigger>
                    <TooltipContent side="right">{label}</TooltipContent>
                  </Tooltip>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
      </TooltipProvider>

      <div className="flex min-h-svh flex-col md:pl-20 xl:pl-64 print:min-h-0 print:pl-0">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b bg-card/95 px-4 backdrop-blur md:px-6 print:hidden">
          <div className="md:hidden">{brand}</div>
          <div className="ml-auto flex items-center gap-2">{headerActions}</div>
        </header>

        <main
          id="main"
          tabIndex={-1}
          className="flex-1 px-4 pt-6 pb-28 outline-none md:px-6 md:pb-10 xl:px-10 print:p-0"
        >
          {children}
        </main>
      </div>

      {/* Phones: the bottom bar. */}
      <nav
        aria-label={labels.navigation}
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
      >
        <ul
          className="grid h-16"
          style={{ gridTemplateColumns: `repeat(${barItems.length + (overflow ? 1 : 0)}, minmax(0, 1fr))` }}
        >
          {barItems.map(({ id, label, href, icon: Icon, active, badge }) => (
            <li key={id} className="min-w-0">
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "focus-ring flex h-full flex-col items-center justify-center gap-1 px-1 text-sm font-medium text-muted-foreground",
                  active && "font-semibold text-primary",
                )}
              >
                <span
                  className={cn(
                    "relative flex h-7 w-12 items-center justify-center rounded-full transition-colors",
                    active && "bg-accent",
                  )}
                >
                  <Icon className="size-5" />
                  <BadgeCount badge={badge} className="absolute -top-1.5 -right-1" />
                </span>
                <span className="w-full truncate text-center">{label}</span>
                <BadgeWords badge={badge} />
              </Link>
            </li>
          ))}
          {overflow ? (
            <li className="min-w-0">
              <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
                <SheetTrigger
                  className={cn(
                    "focus-ring flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-sm font-medium text-muted-foreground",
                    moreActive && "font-semibold text-primary",
                  )}
                >
                  <span
                    className={cn("flex h-7 w-12 items-center justify-center rounded-full", moreActive && "bg-accent")}
                  >
                    <EllipsisIcon className="size-5" />
                  </span>
                  <span className="w-full truncate text-center">{labels.more}</span>
                </SheetTrigger>
                <SheetContent side="bottom" closeLabel={labels.close}>
                  <SheetHeader>
                    <SheetTitle>{labels.more}</SheetTitle>
                  </SheetHeader>
                  <SheetBody className="pb-6">
                    <ul className="flex flex-col gap-1">
                      {moreItems.map(({ id, label, href, icon: Icon, active, badge }) => (
                        <li key={id}>
                          <Link
                            href={href}
                            aria-current={active ? "page" : undefined}
                            onClick={() => setMoreOpen(false)}
                            className={cn(
                              "focus-ring flex h-14 items-center gap-4 rounded-lg px-3 text-base font-medium text-heading hover:bg-muted",
                              active && "bg-accent font-semibold text-accent-foreground",
                            )}
                          >
                            <Icon className="size-5 shrink-0" />
                            {label}
                            <BadgeCount badge={badge} className="ml-auto" />
                            <BadgeWords badge={badge} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </SheetBody>
                </SheetContent>
              </Sheet>
            </li>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}

/** One `h1` per screen, an optional supporting line, and the screen's primary actions. */
function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="page-header"
      className={cn("mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between", className)}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{title}</h1>
        {description ? <p className="text-base text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-3 print:hidden">{actions}</div> : null}
    </div>
  );
}

export { AppShell, PageHeader };
