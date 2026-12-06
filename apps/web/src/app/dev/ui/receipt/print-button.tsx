"use client";

import { Button } from "@site-saathi/ui/components/button";
import { PrinterIcon } from "lucide-react";

export function PrintButton({ label }: { label: string }) {
  return (
    <Button className="print:hidden" onClick={() => window.print()}>
      <PrinterIcon data-icon="inline-start" aria-hidden="true" />
      {label}
    </Button>
  );
}
