"use client";

import { Button } from "@site-saathi/ui/components/button";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

// The pieces the counter's right panel shares between the Book and Collect payment tabs.

/** The right panel's header. It takes focus when it appears: the control that opened it is gone. */
export function DetailHeader({
  title,
  description,
  onClose,
}: {
  title: string;
  description: string;
  onClose: () => void;
}) {
  const t = useTranslations("counter");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <header className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm font-medium text-muted-foreground">{description}</p>
        <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold text-heading outline-none">
          {title}
        </h2>
      </div>
      <Button variant="ghost" size="icon" aria-label={t("hold.close")} onClick={onClose}>
        <XIcon aria-hidden="true" />
      </Button>
    </header>
  );
}

export function FormSkeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="sr-only">
        {label}
      </p>
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}

/** One label and value of the panel's facts. */
export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-base font-semibold text-heading">{children}</dd>
    </div>
  );
}
