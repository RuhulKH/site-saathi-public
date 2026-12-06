"use client";

import type { AppRouter } from "@site-saathi/api/routers/index";
import { formatDateTime, formatMoney, formatPhone } from "@site-saathi/i18n/format";
import { Alert, AlertDescription, AlertTitle } from "@site-saathi/ui/components/alert";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { isValidMobile } from "@site-saathi/ui/lib/form-values";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { ArrowLeftIcon, CalendarClockIcon, CircleAlertIcon, CircleCheckIcon, InfoIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { CLOSED_REASON_KEYS, PAGE_STATE_DETAIL_KEYS, PAGE_STATE_KEYS, REGISTER_OUTCOME_KEYS } from "@/i18n/launch-keys";
import { useTRPC } from "@/utils/trpc";

type RegisterResult = inferRouterOutputs<AppRouter>["launches"]["register"];
type Form = inferRouterOutputs<AppRouter>["launches"]["registerForm"];

/**
 * The register form (spec 0018, AC-7, AC-8): the launch, then the name and mobile (read only when the account is
 * already the builder's customer). A team account, a closed window, or an existing registration shows its notice in
 * place of the form. Registering lands on the customer's registration page.
 */
export function RegisterScreen({ slug }: { slug: string }) {
  const t = useTranslations("launch.registerForm");
  const trpc = useTRPC();
  const form = useQuery(trpc.launches.registerForm.queryOptions({ slug }));
  const back = (
    <Link href={`/launch/${slug}` as Route} className={buttonVariants({ variant: "ghost" })}>
      <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
      {t("backToPage")}
    </Link>
  );

  if (form.isPending) {
    return (
      <>
        <p role="status" className="sr-only">
          {t("loading")}
        </p>
        <Skeleton className="h-96 rounded-xl" />
      </>
    );
  }
  if (form.isError) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className="flex flex-col items-start gap-3">
          {t("failed")}
          <Button type="button" variant="outline" onClick={() => void form.refetch()}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return <Loaded slug={slug} form={form.data} back={back} />;
}

function Loaded({ slug, form, back }: { slug: string; form: Form; back: React.ReactNode }) {
  const t = useTranslations("launch.registerForm");
  const tl = useTranslations("launch");
  const trpc = useTRPC();
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState(form.prefill.name);
  const [mobile, setMobile] = useState(form.prefill.mobile);
  const [errors, setErrors] = useState<{ name?: string; mobile?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const register = useMutation(trpc.launches.register.mutationOptions());
  const registrationHref = `/sites/${form.siteId}/registration` as Route;
  const locked = form.prefill.locked;

  const answered = (result: RegisterResult) => {
    switch (result.outcome) {
      case "registered":
      case "already_registered":
        router.push(`/sites/${result.siteId}/registration` as Route);
        return;
      case "registration_closed":
        setFailure(tl(CLOSED_REASON_KEYS[result.reason]));
        return;
      default:
        setFailure(tl(REGISTER_OUTCOME_KEYS[result.outcome]));
    }
  };

  const submit = () => {
    setFailure(null);
    const found: { name?: string; mobile?: string } = {};
    if (!locked && name.trim() === "") found.name = t("errors.name");
    if (!locked && !isValidMobile(mobile)) found.mobile = t("errors.mobile");
    setErrors(found);
    if (found.name || found.mobile) {
      document.getElementById(`${id}-${found.name ? "name" : "mobile"}`)?.focus();
      return;
    }
    register.mutate(
      { slug, name: name.trim(), mobile },
      { onSuccess: answered, onError: () => setFailure(t("failedSave")) },
    );
  };

  const notice = form.registration ? (
    <Alert variant="success" role="status">
      <CircleCheckIcon aria-hidden="true" />
      <AlertTitle>{t("registered")}</AlertTitle>
      <AlertDescription>
        <Link href={registrationHref} className={buttonVariants({ className: "mt-2" })}>
          {t("openRegistration")}
        </Link>
      </AlertDescription>
    </Alert>
  ) : form.teamMember ? (
    <Alert variant="warning" role="status">
      <CircleAlertIcon aria-hidden="true" />
      <AlertDescription>{t("teamMember")}</AlertDescription>
    </Alert>
  ) : form.state !== "open" ? (
    <Alert variant="info" role="status">
      <InfoIcon aria-hidden="true" />
      <AlertTitle>{tl(PAGE_STATE_KEYS[form.state])}</AlertTitle>
      <AlertDescription>
        {tl(PAGE_STATE_DETAIL_KEYS[form.state], {
          mobile: form.launch?.officeMobile ? formatPhone(form.launch.officeMobile) : "",
        })}
      </AlertDescription>
    </Alert>
  ) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1 className="text-2xl font-bold tracking-tight">{t("title", { site: form.siteName })}</h1>
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {form.launch ? (
          <div className="flex flex-col gap-1 rounded-lg bg-muted p-4">
            <p className="flex items-center gap-2 font-semibold text-heading">
              <CalendarClockIcon aria-hidden="true" className="size-5 text-primary" />
              <span className="tabular-nums">{formatDateTime(form.launch.startsAt)}</span>
            </p>
            <p className="text-sm text-muted-foreground">
              {tl("public.fee", {
                fee: formatMoney(form.launch.feePerSelectionPaise),
                cap: form.launch.maxSelections,
              })}
            </p>
          </div>
        ) : null}
        {notice ?? (
          <form
            id={`${id}-form`}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <FieldGroup>
              <Field data-invalid={errors.name ? true : undefined}>
                <FieldLabel htmlFor={`${id}-name`} required={!locked}>
                  {t("name")}
                </FieldLabel>
                <Input
                  id={`${id}-name`}
                  value={name}
                  readOnly={locked}
                  maxLength={120}
                  autoComplete="name"
                  onChange={(event) => {
                    setName(event.target.value);
                    setErrors((current) => ({ ...current, name: undefined }));
                  }}
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={errors.name ? `${id}-name-error` : locked ? `${id}-locked` : undefined}
                />
                {errors.name ? <FieldError id={`${id}-name-error`}>{errors.name}</FieldError> : null}
              </Field>
              <Field data-invalid={errors.mobile ? true : undefined}>
                <FieldLabel htmlFor={`${id}-mobile`} required={!locked}>
                  {t("mobile")}
                </FieldLabel>
                <PhoneInput
                  id={`${id}-mobile`}
                  value={mobile}
                  readOnly={locked}
                  onValueChange={(value) => {
                    setMobile(value);
                    setErrors((current) => ({ ...current, mobile: undefined }));
                  }}
                  aria-invalid={errors.mobile ? true : undefined}
                  aria-describedby={[
                    locked ? `${id}-locked` : `${id}-mobile-hint`,
                    errors.mobile ? `${id}-mobile-error` : null,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                />
                {locked ? null : <FieldDescription id={`${id}-mobile-hint`}>{t("mobileHint")}</FieldDescription>}
                {errors.mobile ? <FieldError id={`${id}-mobile-error`}>{errors.mobile}</FieldError> : null}
              </Field>
              {locked ? <FieldDescription id={`${id}-locked`}>{t("lockedHint")}</FieldDescription> : null}
            </FieldGroup>
            {failure ? (
              <Alert variant="destructive" role="alert" className="mt-6">
                <CircleAlertIcon aria-hidden="true" />
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            ) : null}
          </form>
        )}
      </CardContent>
      <CardFooter className="flex flex-wrap justify-between gap-3 border-t">
        {back}
        {notice ? null : (
          <Button type="submit" form={`${id}-form`} size="lg" loading={register.isPending}>
            {register.isPending ? t("submitting") : t("submit")}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
