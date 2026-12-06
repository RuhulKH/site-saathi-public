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
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { useTRPC } from "@/utils/trpc";

import { useRefreshProfile } from "./edit-fields";

type DeleteSiteDialogProps = {
  siteId: string;
  site: { name: string; code: string };
  /** Counts the openings: each one starts with no refusal shown, while a closing dialog keeps its last state. */
  opening: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * Confirms deleting a Draft site (AC-16), naming it and its code, and sends `sites.delete`. The server checks Draft
 * again under the site lock: a site another admin moved on meanwhile answers `not_draft`, which closes the dialog and
 * refreshes the card. A deleted site is gone from every list, so the admin lands on the site picker.
 */
export function DeleteSiteDialog({ siteId, site, opening, open, onOpenChange }: DeleteSiteDialogProps) {
  const t = useTranslations("siteProfile.delete");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("cancel")}>
        <DeleteForm key={opening} siteId={siteId} site={site} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function DeleteForm({
  siteId,
  site,
  onClose,
}: Pick<DeleteSiteDialogProps, "siteId" | "site"> & { onClose: () => void }) {
  const t = useTranslations("siteProfile.delete");
  const trpc = useTRPC();
  const router = useRouter();
  const refresh = useRefreshProfile();
  const [failed, setFailed] = useState(false);
  const remove = useMutation(trpc.sites.delete.mutationOptions());

  const submit = () => {
    setFailed(false);
    remove.mutate(
      { siteId },
      {
        onSuccess: (result) => {
          if (result.outcome === "deleted") {
            toast.success(t("deleted", { site: site.name }));
            router.replace("/sites");
            return;
          }
          toast(t("notDraft", { site: site.name }));
          onClose();
          refresh();
        },
        onError: () => setFailed(true),
      },
    );
  };

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("title", { site: site.name })}</DialogTitle>
        <DialogDescription>{t("description", { site: site.name, code: site.code })}</DialogDescription>
      </DialogHeader>

      {failed ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{t("failed")}</AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button type="submit" variant="destructive" loading={remove.isPending}>
          {remove.isPending ? t("working") : t("button")}
        </Button>
      </DialogFooter>
    </form>
  );
}
