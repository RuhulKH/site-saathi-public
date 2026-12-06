"use client";

import { formatDate } from "@site-saathi/i18n/format";
import { Button } from "@site-saathi/ui/components/button";
import { Checkbox } from "@site-saathi/ui/components/checkbox";
import { DateInput } from "@site-saathi/ui/components/date-input";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { MoneyInput } from "@site-saathi/ui/components/money-input";
import { OtpInput } from "@site-saathi/ui/components/otp-input";
import { PhoneInput } from "@site-saathi/ui/components/phone-input";
import { isValidMobile } from "@site-saathi/ui/lib/form-values";
import { useForm } from "@tanstack/react-form";
import { useTranslations } from "next-intl";
import { useState } from "react";
import z from "zod";

import { GallerySection } from "./gallery-section";

type Values = {
  name: string;
  phone: string;
  amount: bigint | null;
  date: string | null;
  otp: string;
  terms: boolean;
};

const EMPTY: Values = { name: "", phone: "", amount: null, date: null, otp: "", terms: false };

function describe(values: Values) {
  return JSON.stringify(values, (_, value) => (typeof value === "bigint" ? `${value}n` : value), 2);
}

/** Error ids for `aria-describedby`, only while a field shows an error. */
function describedBy(name: string, invalid: boolean, hint = false) {
  const ids = [hint ? `live-${name}-hint` : "", invalid ? `live-${name}-error` : ""].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}

export function LiveFormSection() {
  const t = useTranslations("dev.liveForm");
  const g = useTranslations("dev.gallery");
  const inputs = useTranslations("dev.inputs");
  const [result, setResult] = useState<string | null>(null);

  const schemas = {
    name: z.string().trim().min(2, t("errors.name")),
    phone: z.string().refine(isValidMobile, t("errors.phone")),
    amount: z.custom<bigint | null>((value) => typeof value === "bigint" && value > 0n, t("errors.amount")),
    date: z.custom<string | null>((value) => typeof value === "string" && value !== "", t("errors.date")),
    otp: z.string().regex(/^\d{6}$/, t("errors.otp")),
    terms: z.boolean().refine(Boolean, t("errors.terms")),
  };

  const form = useForm({
    defaultValues: EMPTY,
    onSubmit: ({ value }) => setResult(describe(value)),
  });

  return (
    <GallerySection id="live-form" title={g("sections.liveForm")} description={t("description")}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            form.handleSubmit();
          }}
          className="flex flex-col gap-6 rounded-xl border bg-card p-5 shadow-card"
        >
          <FieldGroup>
            <form.Field name="name" validators={{ onSubmit: schemas.name }}>
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel htmlFor="live-name" required>
                      {t("fields.name")}
                    </FieldLabel>
                    <Input
                      id="live-name"
                      autoComplete="name"
                      required
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy("name", invalid)}
                    />
                    <FieldError id="live-name-error" errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="phone" validators={{ onBlur: schemas.phone, onSubmit: schemas.phone }}>
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel htmlFor="live-phone" required>
                      {t("fields.phone")}
                    </FieldLabel>
                    <PhoneInput
                      id="live-phone"
                      required
                      value={field.state.value}
                      onValueChange={field.handleChange}
                      onBlur={field.handleBlur}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy("phone", invalid, true)}
                    />
                    <FieldDescription id="live-phone-hint">{t("hints.phone")}</FieldDescription>
                    <FieldError id="live-phone-error" errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="amount" validators={{ onSubmit: schemas.amount }}>
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel htmlFor="live-amount" required>
                      {t("fields.amount")}
                    </FieldLabel>
                    <MoneyInput
                      id="live-amount"
                      required
                      value={field.state.value}
                      onValueChange={field.handleChange}
                      onBlur={field.handleBlur}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy("amount", invalid, true)}
                    />
                    <FieldDescription id="live-amount-hint">{t("hints.amount")}</FieldDescription>
                    <FieldError id="live-amount-error" errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="date" validators={{ onSubmit: schemas.date }}>
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel id="live-date-label" htmlFor="live-date" required>
                      {t("fields.date")}
                    </FieldLabel>
                    <DateInput
                      id="live-date"
                      labelId="live-date-label"
                      required
                      value={field.state.value}
                      onValueChange={field.handleChange}
                      onBlur={field.handleBlur}
                      placeholder={inputs("placeholders.date")}
                      formatValue={formatDate}
                      calendarProps={{
                        labels: {
                          labelPrevious: () => t("calendar.previous"),
                          labelNext: () => t("calendar.next"),
                        },
                      }}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy("date", invalid)}
                    />
                    <FieldError id="live-date-error" errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="otp" validators={{ onSubmit: schemas.otp }}>
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <FieldLabel htmlFor="live-otp" required>
                      {t("fields.otp")}
                    </FieldLabel>
                    <OtpInput
                      id="live-otp"
                      value={field.state.value}
                      onValueChange={field.handleChange}
                      onBlur={field.handleBlur}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedBy("otp", invalid)}
                    />
                    <FieldError id="live-otp-error" errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="terms" validators={{ onSubmit: schemas.terms }}>
              {(field) => {
                const invalid = field.state.meta.errors.length > 0;
                return (
                  <Field data-invalid={invalid || undefined}>
                    <Field orientation="horizontal">
                      <Checkbox
                        id="live-terms"
                        checked={field.state.value}
                        onCheckedChange={field.handleChange}
                        aria-invalid={invalid || undefined}
                        aria-describedby={describedBy("terms", invalid)}
                      />
                      <FieldLabel htmlFor="live-terms">{t("fields.terms")}</FieldLabel>
                    </Field>
                    <FieldError id="live-terms-error" errors={field.state.meta.errors} />
                  </Field>
                );
              }}
            </form.Field>
          </FieldGroup>

          <div className="flex flex-col gap-3 md:flex-row">
            <form.Subscribe selector={(state) => state.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" loading={isSubmitting}>
                  {t("submit")}
                </Button>
              )}
            </form.Subscribe>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                form.reset();
                setResult(null);
              }}
            >
              {t("reset")}
            </Button>
          </div>
        </form>

        <div className="flex flex-col gap-3 rounded-xl border bg-card p-5 shadow-card">
          <h3 className="text-lg font-semibold">{t("result")}</h3>
          <output htmlFor="live-name live-phone live-amount live-date live-otp live-terms" aria-live="polite">
            {result ? (
              <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-sm text-heading">{result}</pre>
            ) : (
              <p className="text-base text-muted-foreground">{t("nothingYet")}</p>
            )}
          </output>
        </div>
      </div>
    </GallerySection>
  );
}
