import { Button } from "@site-saathi/ui/components/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { useForm } from "@tanstack/react-form";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { toast } from "@site-saathi/ui/components/sonner";
import z from "zod";

import { authClient } from "@/lib/auth-client";
import { authErrorKey } from "@/lib/auth-errors";

/** Sign up; `next` is a checked return path (spec 0018, AC-7), else the landing path. */
export function SignUpForm({ onSwitchToSignIn, next = null }: { onSwitchToSignIn: () => void; next?: string | null }) {
  const t = useTranslations("auth");
  const router = useRouter();

  const form = useForm({
    defaultValues: {
      email: "",
      password: "",
      name: "",
    },
    onSubmit: async ({ value }) => {
      await authClient.signUp.email(
        {
          email: value.email,
          password: value.password,
          name: value.name,
        },
        {
          onSuccess: () => {
            router.push((next ?? "/") as Route);
            toast.success(t("signUp.success"));
          },
          onError: (error) => {
            toast.error(t(authErrorKey(error.error)));
          },
        },
      );
    },
    validators: {
      onSubmit: z.object({
        name: z.string().trim().min(2, t("errors.nameTooShort")),
        email: z.email(t("errors.emailInvalid")),
        password: z.string().min(8, t("errors.passwordTooShort")),
      }),
    },
  });

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">{t("signUp.title")}</h1>
        <p className="text-base text-muted-foreground">{t("signUp.subtitle")}</p>
      </header>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          form.handleSubmit();
        }}
        className="flex flex-col gap-6 rounded-xl border bg-card p-6 shadow-card"
      >
        <FieldGroup>
          <form.Field name="name">
            {(field) => {
              const invalid = field.state.meta.errors.length > 0;
              return (
                <Field data-invalid={invalid || undefined}>
                  <FieldLabel htmlFor={field.name} required>
                    {t("fields.name.label")}
                  </FieldLabel>
                  <Input
                    id={field.name}
                    name={field.name}
                    autoComplete="name"
                    required
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? `${field.name}-error` : undefined}
                  />
                  <FieldError id={`${field.name}-error`} errors={field.state.meta.errors} />
                </Field>
              );
            }}
          </form.Field>

          <form.Field name="email">
            {(field) => {
              const invalid = field.state.meta.errors.length > 0;
              return (
                <Field data-invalid={invalid || undefined}>
                  <FieldLabel htmlFor={field.name} required>
                    {t("fields.email.label")}
                  </FieldLabel>
                  <Input
                    id={field.name}
                    name={field.name}
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    required
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? `${field.name}-error` : undefined}
                  />
                  <FieldError id={`${field.name}-error`} errors={field.state.meta.errors} />
                </Field>
              );
            }}
          </form.Field>

          <form.Field name="password">
            {(field) => {
              const invalid = field.state.meta.errors.length > 0;
              return (
                <Field data-invalid={invalid || undefined}>
                  <FieldLabel htmlFor={field.name} required>
                    {t("fields.password.label")}
                  </FieldLabel>
                  <Input
                    id={field.name}
                    name={field.name}
                    type="password"
                    autoComplete="new-password"
                    required
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    aria-invalid={invalid || undefined}
                    aria-describedby={`${field.name}-hint${invalid ? ` ${field.name}-error` : ""}`}
                  />
                  <FieldDescription id={`${field.name}-hint`}>{t("fields.password.hint")}</FieldDescription>
                  <FieldError id={`${field.name}-error`} errors={field.state.meta.errors} />
                </Field>
              );
            }}
          </form.Field>
        </FieldGroup>

        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(isSubmitting) => (
            <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
              {isSubmitting ? t("signUp.submitting") : t("signUp.submit")}
            </Button>
          )}
        </form.Subscribe>
      </form>

      <p className="flex flex-wrap items-center justify-center gap-x-1 text-base text-muted-foreground">
        {t("signUp.switchPrompt")}
        <Button variant="link" className="px-2" onClick={onSwitchToSignIn}>
          {t("signUp.switchAction")}
        </Button>
      </p>
    </div>
  );
}
