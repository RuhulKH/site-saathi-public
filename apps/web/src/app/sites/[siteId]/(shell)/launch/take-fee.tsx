"use client";

import { feeOf, selectionsLeftToBuy } from "@site-saathi/api/modules/launches/rules";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatMoney } from "@site-saathi/i18n/format";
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
import { Field, FieldDescription, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { CircleAlertIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { MoneyText } from "@/components/domain/money-text";
import { CLOSED_REASON_KEYS, KYC_BASIC_KEYS } from "@/i18n/launch-keys";
import { useTRPC } from "@/utils/trpc";

type FeeResult = inferRouterOutputs<AppRouter>["registrations"]["recordFee"];
export type FeeRecorded = Extract<FeeResult, { outcome: "fee_recorded" }>;

/**
 * Take fee (spec 0018, AC-12): how many selections the cash buys (1 up to what the cap leaves), the amount in full
 * Indian grouping, and a confirm once the cash is in hand. The entry keeps one `clientRef` for every retry, so a
 * resent confirm returns the first fee rather than taking the cash twice.
 */
export function TakeFeeDialog({
  open,
  onOpenChange,
  ...form
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  registrationId: string;
  number: string;
  name: string;
  allowed: number;
  cap: number;
  feePerSelectionPaise: bigint;
  onRecorded: (result: FeeRecorded) => void;
}) {
  const t = useTranslations("launch.fee");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("close")}>
        {open ? <FeeForm {...form} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function FeeForm({
  siteId,
  registrationId,
  number,
  name,
  allowed,
  cap,
  feePerSelectionPaise,
  onRecorded,
  onCancel,
}: {
  siteId: string;
  registrationId: string;
  number: string;
  name: string;
  allowed: number;
  cap: number;
  feePerSelectionPaise: bigint;
  onRecorded: (result: FeeRecorded) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("launch.fee");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const id = useId();
  // One per entry, kept across retries (spec 0005, AC-7).
  const [clientRef] = useState(() => crypto.randomUUID());
  const [fee, setFee] = useState(feePerSelectionPaise);
  const max = Math.max(1, selectionsLeftToBuy(cap, allowed));
  const [selections, setSelections] = useState(1);
  const [failure, setFailure] = useState<string | null>(null);
  const record = useMutation(trpc.registrations.recordFee.mutationOptions());
  const amount = feeOf(selections, fee);

  const choose = (next: number) => {
    setSelections(Math.min(max, Math.max(1, next)));
    setFailure(null);
  };

  const answered = (result: FeeResult) => {
    switch (result.outcome) {
      case "fee_recorded":
        toast.success(t("recorded", { number: result.payment.receiptNumber }));
        onRecorded(result);
        return;
      case "kyc_basics_missing":
        setFailure(
          t("outcome.kycMissing", { items: result.missing.map((item) => tl(KYC_BASIC_KEYS[item])).join(", ") }),
        );
        return;
      case "over_cap":
        setFailure(t("outcome.overCap", { cap: result.cap, allowed: result.allowed }));
        return;
      case "fee_changed":
        setFee(result.feePerSelectionPaise);
        setFailure(t("outcome.feeChanged", { fee: formatMoney(result.feePerSelectionPaise) }));
        return;
      case "registration_closed":
        setFailure(tl(CLOSED_REASON_KEYS[result.reason]));
        return;
      case "site_not_open":
        setFailure(t("outcome.siteNotOpen"));
    }
  };

  const submit = () => {
    setFailure(null);
    record.mutate(
      { siteId, registrationId, selections, expectedFeePerSelectionPaise: fee, clientRef },
      { onSuccess: answered, onError: () => toast.error(t("failedSave")) },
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
        <DialogDescription>{t("description", { name, number })}</DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor={`${id}-selections`}>{t("selections")}</FieldLabel>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("fewer")}
            aria-controls={`${id}-selections`}
            disabled={selections <= 1}
            onClick={() => choose(selections - 1)}
          >
            <MinusIcon aria-hidden="true" />
          </Button>
          <Input
            id={`${id}-selections`}
            type="number"
            inputMode="numeric"
            min={1}
            max={max}
            value={selections}
            onChange={(event) => choose(Number(event.target.value) || 1)}
            className="w-24 text-center text-lg font-semibold tabular-nums"
            aria-describedby={`${id}-selections-hint`}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("more")}
            aria-controls={`${id}-selections`}
            disabled={selections >= max}
            onClick={() => choose(selections + 1)}
          >
            <PlusIcon aria-hidden="true" />
          </Button>
        </div>
        <FieldDescription id={`${id}-selections-hint`}>{t("selectionsHint", { max, allowed, cap })}</FieldDescription>
      </Field>
      <div className="flex flex-col gap-1 rounded-lg bg-muted px-4 py-4" aria-live="polite">
        <p className="text-sm text-muted-foreground">{t("amount")}</p>
        <MoneyText paise={amount} className="text-amount font-bold text-heading" />
        <p className="text-sm text-muted-foreground">{t("amountLine", { selections, fee: formatMoney(fee) })}</p>
      </div>
      {failure ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="submit" loading={record.isPending}>
          {record.isPending ? t("confirming") : t("confirm", { amount: formatMoney(amount) })}
        </Button>
      </DialogFooter>
    </form>
  );
}
