"use client";

import { Alert, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@site-saathi/ui/components/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "@/utils/trpc";

/** The same rule as the server's `MOBILE_PATTERN` and the `tenant_privacy_contact_mobile` CHECK. */
const MOBILE = /^[6-9][0-9]{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Contact = { name: string; mobile: string; email: string };

/**
 * The builder's privacy contact (spec 0017, AC-9): who customers contact to see, correct, or erase their data. The KYC
 * consent notice names them, so consent cannot be recorded until it is set.
 */
export function PrivacyContactCard({ tenantId }: { tenantId: string }) {
  const t = useTranslations("sites.builderSettings.privacy");
  const trpc = useTRPC();
  const contact = useQuery(trpc.builder.privacyContact.queryOptions({ tenantId }));
  const id = useId();

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 id={`${id}-title`} className="flex items-center gap-2">
            <ShieldCheckIcon className="size-5 text-primary" aria-hidden="true" />
            {t("title")}
          </h2>
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      {contact.isPending ? (
        <CardContent>
          <p role="status" className="sr-only">
            {t("loading")}
          </p>
          <Skeleton className="h-56 rounded-lg" />
        </CardContent>
      ) : contact.isError ? (
        <CardContent>
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden="true" />
            <AlertDescription className="flex flex-col items-start gap-3">
              {t("failed")}
              <Button variant="outline" onClick={() => void contact.refetch()}>
                {t("retry")}
              </Button>
            </AlertDescription>
          </Alert>
        </CardContent>
      ) : (
        <ContactForm tenantId={tenantId} saved={contact.data} />
      )}
    </Card>
  );
}

function ContactForm({ tenantId, saved }: { tenantId: string; saved: Contact | null }) {
  const t = useTranslations("sites.builderSettings.privacy");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [value, setValue] = useState<Contact>(saved ?? { name: "", mobile: "", email: "" });
  const [submitted, setSubmitted] = useState(false);
  const save = useMutation(trpc.builder.setPrivacyContact.mutationOptions());

  const problems = {
    name: value.name.trim() === "" ? t("nameRequired") : null,
    mobile: MOBILE.test(value.mobile) ? null : t("mobileInvalid"),
    email: EMAIL.test(value.email.trim()) ? null : t("emailInvalid"),
  };
  const shown = (field: keyof Contact) => (submitted ? problems[field] : null);

  const submit = () => {
    setSubmitted(true);
    const first = (["name", "mobile", "email"] as const).find((field) => problems[field] !== null);
    if (first) {
      document.getElementById(`${id}-${first}`)?.focus();
      return;
    }
    save.mutate(
      { tenantId, name: value.name.trim(), mobile: value.mobile, email: value.email.trim() },
      {
        onSuccess: () => {
          toast.success(t("saved"));
          void queryClient.invalidateQueries({ queryKey: trpc.builder.privacyContact.queryKey({ tenantId }) });
        },
        onError: () => toast.error(t("failedSave"), { action: { label: t("retry"), onClick: submit } }),
      },
    );
  };

  const field = (name: keyof Contact) => ({
    id: `${id}-${name}`,
    "aria-invalid": shown(name) ? true : undefined,
    "aria-describedby": shown(name) ? `${id}-${name}-error` : undefined,
  });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <CardContent className="flex flex-col gap-5">
        {saved === null ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertDescription>{t("notSet")}</AlertDescription>
          </Alert>
        ) : null}
        <FieldGroup>
          <Field data-invalid={shown("name") ? true : undefined}>
            <FieldLabel htmlFor={`${id}-name`} required>
              {t("name")}
            </FieldLabel>
            <Input
              {...field("name")}
              required
              maxLength={120}
              autoComplete="name"
              value={value.name}
              onChange={(event) => setValue({ ...value, name: event.target.value })}
            />
            {shown("name") ? <FieldError id={`${id}-name-error`}>{shown("name")}</FieldError> : null}
          </Field>
          <Field data-invalid={shown("mobile") ? true : undefined}>
            <FieldLabel htmlFor={`${id}-mobile`} required>
              {t("mobile")}
            </FieldLabel>
            <PhoneInput
              {...field("mobile")}
              required
              value={value.mobile}
              onValueChange={(mobile) => setValue({ ...value, mobile })}
            />
            {shown("mobile") ? <FieldError id={`${id}-mobile-error`}>{shown("mobile")}</FieldError> : null}
          </Field>
          <Field data-invalid={shown("email") ? true : undefined}>
            <FieldLabel htmlFor={`${id}-email`} required>
              {t("email")}
            </FieldLabel>
            <Input
              {...field("email")}
              type="email"
              required
              maxLength={254}
              autoComplete="email"
              value={value.email}
              onChange={(event) => setValue({ ...value, email: event.target.value })}
            />
            {shown("email") ? <FieldError id={`${id}-email-error`}>{shown("email")}</FieldError> : null}
          </Field>
        </FieldGroup>
      </CardContent>
      <CardFooter className="justify-end">
        <Button type="submit" loading={save.isPending}>
          {save.isPending ? t("saving") : t("save")}
        </Button>
      </CardFooter>
    </form>
  );
}
