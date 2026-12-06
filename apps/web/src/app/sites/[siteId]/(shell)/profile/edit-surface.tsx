"use client";

import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@site-saathi/ui/components/dialog";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@site-saathi/ui/components/sheet";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { useMediaQuery, WIDE_QUERY } from "@/lib/use-media-query";

type EditSurfaceProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** A problem with the whole save (stale, closed, offline), shown above the buttons. */
  problem: string | null;
  saving: boolean;
  onSubmit: () => void;
  /** The submit button's words, and its words while pending; Save and Saving unless given. */
  submitLabel?: string;
  savingLabel?: string;
  children: React.ReactNode;
};

/**
 * One card's edit form (spec 0012, AC-2): a bottom sheet below the `md` breakpoint and a dialog from it. The
 * editor that renders it keeps the typed values, so a phone turned across the breakpoint, or a refused save,
 * loses nothing. Save sends the form; Cancel and Escape close it.
 */
export function EditSurface({
  open,
  onOpenChange,
  title,
  description,
  problem,
  saving,
  onSubmit,
  submitLabel,
  savingLabel,
  children,
}: EditSurfaceProps) {
  const t = useTranslations("siteProfile.edit");
  const wide = useMediaQuery(WIDE_QUERY);

  const alert = problem ? (
    <Alert variant="destructive" role="alert">
      <CircleAlertIcon aria-hidden="true" />
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  ) : null;
  const buttons = (
    <>
      <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
        {t("cancel")}
      </Button>
      <Button type="submit" loading={saving}>
        {saving ? (savingLabel ?? t("saving")) : (submitLabel ?? t("save"))}
      </Button>
    </>
  );
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  if (wide) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent closeLabel={t("close")} className="md:max-w-xl">
          <form noValidate className="grid gap-5" onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            {children}
            {alert}
            <DialogFooter>{buttons}</DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" closeLabel={t("close")}>
        <form noValidate className="flex flex-col" onSubmit={submit}>
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>
          <SheetBody>
            {children}
            {alert}
          </SheetBody>
          <SheetFooter>{buttons}</SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
