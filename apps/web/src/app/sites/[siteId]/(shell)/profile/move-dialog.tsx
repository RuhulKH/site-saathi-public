"use client";

import {
  hasRequiredReason,
  NOTE_MAX,
  REASON_MOVES,
  type LaunchMissing,
  type SiteMove,
  type SiteStatus,
} from "@site-saathi/api/modules/sites/rules";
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
import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { SITE_STATUS_MESSAGE_KEYS } from "@/i18n/access-keys";
import { LAUNCH_NEED_KEYS, MOVE_KEYS } from "@/i18n/site-profile-keys";
import { useTRPC } from "@/utils/trpc";

type MoveDialogProps = {
  siteId: string;
  siteName: string;
  move: SiteMove;
  /** The status the admin saw when they pressed the move. */
  expectedStatus: SiteStatus;
  /** Counts the openings: each one starts a new form, while a closing dialog keeps showing its last one. */
  opening: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * Confirms one status move (AC-10, AC-15): says what changes, takes a note (a reason of 3 to 500 characters for
 * Undo launch and Reopen), and sends `sites.changeStatus`. A launch the server finds not ready, or plots still
 * unsold, keeps the dialog open with what stands in the way; another admin's move closes it and says so.
 */
export function MoveDialog({ siteId, siteName, move, expectedStatus, opening, open, onOpenChange }: MoveDialogProps) {
  const t = useTranslations("siteProfile");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("moves.cancel")}>
        <MoveForm
          key={opening}
          siteId={siteId}
          siteName={siteName}
          move={move}
          expectedStatus={expectedStatus}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

type Refusal =
  | { kind: "not_ready"; missing: readonly LaunchMissing[] }
  | { kind: "plots_unsold"; available: number; held: number }
  | { kind: "failed" };

function MoveForm({
  siteId,
  siteName,
  move,
  expectedStatus,
  onClose,
}: Omit<MoveDialogProps, "opening" | "open" | "onOpenChange"> & { onClose: () => void }) {
  const t = useTranslations("siteProfile");
  const words = useTranslations("dashboard");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const changeStatus = useMutation(trpc.sites.changeStatus.mutationOptions());
  const needsReason = REASON_MOVES.has(move);

  const refresh = () => {
    for (const queryKey of [trpc.sites.profile.pathKey(), trpc.sites.get.pathKey()]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  const submit = () => {
    setRefusal(null);
    if (!hasRequiredReason(move, note)) {
      setNoteError(t("moves.reasonRequired"));
      return;
    }
    setNoteError(null);
    const trimmed = note.trim();
    changeStatus.mutate(
      { siteId, move, expectedStatus, ...(trimmed ? { note: trimmed } : {}) },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "changed":
              toast.success(
                t("moves.changed", { site: siteName, status: words(SITE_STATUS_MESSAGE_KEYS[result.status]) }),
              );
              onClose();
              break;
            case "status_changed":
              toast(
                t("moves.statusChanged", { site: siteName, status: words(SITE_STATUS_MESSAGE_KEYS[result.status]) }),
              );
              onClose();
              break;
            case "not_allowed":
              toast(t("moves.notAllowed", { site: siteName }));
              onClose();
              break;
            case "reason_required":
              setNoteError(t("moves.reasonRequired"));
              break;
            case "not_ready":
              setRefusal({ kind: "not_ready", missing: result.missing });
              break;
            case "plots_unsold":
              setRefusal({ kind: "plots_unsold", available: result.available, held: result.held });
              break;
          }
          refresh();
        },
        onError: () => setRefusal({ kind: "failed" }),
      },
    );
  };

  const hintId = `${id}-note-hint`;
  const errorId = `${id}-note-error`;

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
        <DialogTitle>{t(MOVE_KEYS[move].title, { site: siteName })}</DialogTitle>
        <DialogDescription>{t(MOVE_KEYS[move].description)}</DialogDescription>
      </DialogHeader>

      <Field data-invalid={noteError ? true : undefined}>
        <FieldLabel htmlFor={`${id}-note`} required={needsReason}>
          {needsReason ? t("moves.reason") : t("moves.note")}
        </FieldLabel>
        <Textarea
          id={`${id}-note`}
          value={note}
          maxLength={NOTE_MAX}
          required={needsReason}
          onChange={(event) => setNote(event.target.value)}
          aria-invalid={noteError ? true : undefined}
          aria-describedby={noteError ? `${hintId} ${errorId}` : hintId}
        />
        <FieldDescription id={hintId}>{needsReason ? t("moves.reasonHint") : t("moves.noteHint")}</FieldDescription>
        <FieldError id={errorId}>{noteError}</FieldError>
      </Field>

      {refusal ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription className="flex flex-col gap-1.5">
            {refusal.kind === "not_ready" ? (
              <>
                <p>{t("moves.notReady", { site: siteName })}</p>
                <ul className="list-disc pl-5">
                  {refusal.missing.map((need) => (
                    <li key={need}>{t(LAUNCH_NEED_KEYS[need])}</li>
                  ))}
                </ul>
              </>
            ) : refusal.kind === "plots_unsold" ? (
              <p>{t("moves.plotsUnsold", { available: refusal.available, held: refusal.held })}</p>
            ) : (
              <p>{t("moves.failed")}</p>
            )}
          </AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t("moves.cancel")}
        </Button>
        <Button type="submit" loading={changeStatus.isPending}>
          {changeStatus.isPending ? t("moves.working") : t(MOVE_KEYS[move].button)}
        </Button>
      </DialogFooter>
    </form>
  );
}
