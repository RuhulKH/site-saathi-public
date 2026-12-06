"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { toast } from "@site-saathi/ui/components/sonner";
import { Textarea } from "@site-saathi/ui/components/textarea";
import { isValidMobile } from "@site-saathi/ui/lib/form-values";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { CLOSED_REASON_KEYS } from "@/i18n/launch-keys";
import { useTRPC } from "@/utils/trpc";

import { EditSurface } from "../profile/edit-surface";

type RegisterResult = inferRouterOutputs<AppRouter>["registrations"]["registerBuyer"];

/**
 * Register a buyer (spec 0018, AC-10): staff and builder admins enter a mobile; a known one shows its saved name read
 * only, as Walk in does, and a new one needs a name. The address fills only a blank one. A dialog from the `md`
 * breakpoint, a bottom sheet below it. Registered or already registered, the registration opens next.
 */
export function RegisterBuyer({
  siteId,
  open,
  onOpenChange,
  onRegistered,
}: {
  siteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRegistered: (registrationId: string) => void;
}) {
  const t = useTranslations("launch.register");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const id = useId();
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [errors, setErrors] = useState<{ mobile?: string; name?: string }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const register = useMutation(trpc.registrations.registerBuyer.mutationOptions());
  const lookup = useQuery({
    ...trpc.customers.lookupByMobile.queryOptions({ siteId, mobile }),
    enabled: open && isValidMobile(mobile),
  });
  const known = isValidMobile(mobile) ? (lookup.data ?? null) : null;

  const reset = () => {
    setMobile("");
    setName("");
    setAddress("");
    setErrors({});
    setProblem(null);
  };

  const answered = (result: RegisterResult) => {
    switch (result.outcome) {
      case "registered":
        toast.success(t("registered", { number: result.number }));
        reset();
        onRegistered(result.registrationId);
        return;
      case "already_registered":
        toast.info(t("alreadyRegistered"));
        reset();
        onRegistered(result.registrationId);
        return;
      case "registration_closed":
        setProblem(tl(CLOSED_REASON_KEYS[result.reason]));
        return;
      case "site_not_open":
        setProblem(tl("closed.siteNotOpen"));
    }
  };

  const submit = () => {
    setProblem(null);
    const found: { mobile?: string; name?: string } = {};
    if (!isValidMobile(mobile)) found.mobile = t("errors.mobile");
    if (!known && name.trim() === "") found.name = t("errors.name");
    setErrors(found);
    if (found.mobile || found.name) {
      document.getElementById(`${id}-${found.mobile ? "mobile" : "name"}`)?.focus();
      return;
    }
    register.mutate(
      { siteId, buyer: { mobile, name: known?.name ?? name.trim(), address: address.trim() || undefined } },
      { onSuccess: answered, onError: () => setProblem(t("failedSave")) },
    );
  };

  return (
    <EditSurface
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title={t("title")}
      description={t("description")}
      problem={problem}
      saving={register.isPending}
      onSubmit={submit}
      submitLabel={t("submit")}
      savingLabel={t("submitting")}
    >
      <FieldGroup>
        <Field data-invalid={errors.mobile ? true : undefined}>
          <FieldLabel htmlFor={`${id}-mobile`} required>
            {t("mobile")}
          </FieldLabel>
          <PhoneInput
            id={`${id}-mobile`}
            value={mobile}
            onValueChange={(value) => {
              setMobile(value);
              setErrors((current) => ({ ...current, mobile: undefined }));
            }}
            aria-invalid={errors.mobile ? true : undefined}
            aria-describedby={errors.mobile ? `${id}-mobile-hint ${id}-mobile-error` : `${id}-mobile-hint`}
          />
          <FieldDescription id={`${id}-mobile-hint`}>{t("mobileHint")}</FieldDescription>
          {errors.mobile ? <FieldError id={`${id}-mobile-error`}>{errors.mobile}</FieldError> : null}
        </Field>
        {known ? (
          <Field>
            <FieldLabel htmlFor={`${id}-known`}>{t("knownName")}</FieldLabel>
            <Input id={`${id}-known`} value={known.name} readOnly aria-describedby={`${id}-known-hint`} />
            <FieldDescription id={`${id}-known-hint`}>{t("knownHint")}</FieldDescription>
          </Field>
        ) : (
          <Field data-invalid={errors.name ? true : undefined}>
            <FieldLabel htmlFor={`${id}-name`} required>
              {t("name")}
            </FieldLabel>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={120}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                setErrors((current) => ({ ...current, name: undefined }));
              }}
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? `${id}-name-error` : undefined}
            />
            {errors.name ? <FieldError id={`${id}-name-error`}>{errors.name}</FieldError> : null}
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor={`${id}-address`}>{t("address")}</FieldLabel>
          <Textarea
            id={`${id}-address`}
            value={address}
            maxLength={500}
            className="min-h-20"
            onChange={(event) => setAddress(event.target.value)}
            aria-describedby={`${id}-address-hint`}
          />
          <FieldDescription id={`${id}-address-hint`}>{t("addressHint")}</FieldDescription>
        </Field>
      </FieldGroup>
    </EditSurface>
  );
}
