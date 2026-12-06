"use client";

import { CANCEL_REASON_MAX_LENGTH } from "@site-saathi/api/modules/launches/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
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
import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, XCircleIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

type CancelResult = inferRouterOutputs<AppRouter>["launches"]["cancel"];

/**
 * Cancel launch (spec 0018, AC-4): a builder admin cancels a draft or published launch, after a confirm that names
 * what happens, with a required reason. Fees already taken stay on the ledger for their refunds (#24).
 */
export function CancelLaunch({
  siteId,
  launch,
  onDone,
}: {
  siteId: string;
  launch: { id: string; version: number };
  onDone: () => void;
}) {
  const t = useTranslations("launch.cancel");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <XCircleIcon data-icon="inline-start" aria-hidden="true" />
        {t("open")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={t("close")}>
          {open ? (
            <CancelForm
              siteId={siteId}
              launch={launch}
              onCancel={() => setOpen(false)}
              onDone={() => {
                setOpen(false);
                onDone();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function CancelForm({
  siteId,
  launch,
  onCancel,
  onDone,
}: {
  siteId: string;
  launch: { id: string; version: number };
  onCancel: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("launch.cancel");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const id = useId();
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const cancel = useMutation(trpc.launches.cancel.mutationOptions());

  const answered = (result: CancelResult) => {
    if (result.outcome === "cancelled") {
      toast.success(t("done"));
      onDone();
      return;
    }
    setFailure(result.outcome === "stale" ? t("stale") : t("notCancellable"));
  };

  const submit = () => {
    setFailure(null);
    if (reason.trim() === "") {
      setProblem(t("reasonRequired"));
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    cancel.mutate(
      { siteId, launchId: launch.id, expectedVersion: launch.version, reason: reason.trim() },
      {
        onSuccess: answered,
        onError: (error) => setFailure(isSiteClosed(error) ? tl("setup.outcome.siteClosed") : t("failed")),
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
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor={`${id}-reason`} required>
          {t("reason")}
        </FieldLabel>
        <Textarea
          id={`${id}-reason`}
          value={reason}
          maxLength={CANCEL_REASON_MAX_LENGTH}
          className="min-h-24"
          onChange={(event) => {
            setReason(event.target.value);
            setProblem(null);
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-reason-hint ${id}-reason-error` : `${id}-reason-hint`}
        />
        <FieldDescription id={`${id}-reason-hint`}>{t("reasonHint")}</FieldDescription>
        {problem ? <FieldError id={`${id}-reason-error`}>{problem}</FieldError> : null}
      </Field>
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("keep")}
        </Button>
        <Button type="submit" variant="destructive" loading={cancel.isPending}>
          {cancel.isPending ? t("confirming") : t("confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
