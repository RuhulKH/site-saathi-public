"use client";

import { SITE_CODE_PATTERN, SITE_NAME_MAX } from "@site-saathi/api/modules/maps/rules";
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@site-saathi/ui/components/select";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { siteHref } from "@/components/shell/nav-config";
import { mapErrorOf } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

type Builder = { id: string; name: string };

type NewSiteButtonProps = {
  /** The builders the user administers, from `access.me`. Empty for the super admin, who picks from every builder. */
  builders: Builder[];
  isSuperAdmin: boolean;
};

/** New site (spec 0007, AC-1): for builder admins and the super admin; creates a draft site and opens its map page. */
export function NewSiteButton({ builders, isSuperAdmin }: NewSiteButtonProps) {
  const t = useTranslations("sites.newSite");
  const tCommon = useTranslations("common");
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden="true" />
        {t("open")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={tCommon("close")}>
          {open ? (
            <NewSiteForm builders={builders} isSuperAdmin={isSuperAdmin} onCancel={() => setOpen(false)} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function NewSiteForm({ builders, isSuperAdmin, onCancel }: NewSiteButtonProps & { onCancel: () => void }) {
  const t = useTranslations("sites.newSite");
  const trpc = useTRPC();
  const router = useRouter();
  const id = useId();
  const allBuilders = useQuery({ ...trpc.tenants.listAll.queryOptions({ limit: 100 }), enabled: isSuperAdmin });
  const choices: Builder[] = isSuperAdmin
    ? (allBuilders.data?.tenants.filter((tenant) => tenant.status === "active") ?? [])
    : builders;

  const [tenantId, setTenantId] = useState<string | null>(builders.length === 1 ? builders[0]!.id : null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<{ builder?: string; name?: string; code?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const create = useMutation(trpc.sites.create.mutationOptions());
  const showBuilder = isSuperAdmin || builders.length > 1;

  const submit = () => {
    setFailure(null);
    const next = {
      builder: tenantId ? undefined : t("builderRequired"),
      name: name.trim() ? undefined : t("nameRequired"),
      code: SITE_CODE_PATTERN.test(code.trim()) ? undefined : t("codeInvalid"),
    };
    setErrors(next);
    if (next.builder || next.name || next.code || !tenantId) return;
    create.mutate(
      { tenantId, name: name.trim(), code: code.trim() },
      {
        onSuccess: ({ siteId }) => {
          toast.success(t("created", { name: name.trim() }));
          router.push(siteHref(siteId, "map"));
        },
        onError: (error) => {
          const refusal = mapErrorOf(error);
          if (refusal?.reason === "site_code_taken") setErrors({ code: t("errors.codeTaken") });
          else setFailure(t(refusal?.reason === "slug_unavailable" ? "errors.slugUnavailable" : "errors.failed"));
        },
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

      <FieldGroup>
        {showBuilder ? (
          <Field data-invalid={errors.builder ? true : undefined}>
            <FieldLabel id={`${id}-builder-label`} htmlFor={`${id}-builder`} required>
              {t("builder")}
            </FieldLabel>
            <Select
              value={tenantId}
              onValueChange={(value) => setTenantId((value as string | null) ?? null)}
              disabled={allBuilders.isLoading}
            >
              <SelectTrigger
                id={`${id}-builder`}
                aria-labelledby={`${id}-builder-label`}
                aria-invalid={errors.builder ? true : undefined}
                aria-describedby={errors.builder ? `${id}-builder-hint ${id}-builder-error` : `${id}-builder-hint`}
                className="w-full"
              >
                <SelectValue>
                  {(value: string | null) =>
                    choices.find((builder) => builder.id === value)?.name ??
                    (allBuilders.isLoading ? t("buildersLoading") : t("builderPlaceholder"))
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {choices.map((builder) => (
                  <SelectItem key={builder.id} value={builder.id}>
                    {builder.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldDescription id={`${id}-builder-hint`}>
              {allBuilders.isError ? t("buildersFailed") : t("builderHint")}
            </FieldDescription>
            <FieldError id={`${id}-builder-error`}>{errors.builder}</FieldError>
          </Field>
        ) : null}

        <Field data-invalid={errors.name ? true : undefined}>
          <FieldLabel htmlFor={`${id}-name`} required>
            {t("name")}
          </FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={SITE_NAME_MAX}
            autoComplete="off"
            required
            onChange={(event) => setName(event.target.value)}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? `${id}-name-hint ${id}-name-error` : `${id}-name-hint`}
          />
          <FieldDescription id={`${id}-name-hint`}>{t("nameHint")}</FieldDescription>
          <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
        </Field>

        <Field data-invalid={errors.code ? true : undefined}>
          <FieldLabel htmlFor={`${id}-code`} required>
            {t("code")}
          </FieldLabel>
          <Input
            id={`${id}-code`}
            value={code}
            maxLength={6}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
            className="w-40 font-semibold tracking-widest uppercase"
            onChange={(event) => setCode(event.target.value.toUpperCase().replace(/\s/g, ""))}
            aria-invalid={errors.code ? true : undefined}
            aria-describedby={errors.code ? `${id}-code-hint ${id}-code-error` : `${id}-code-hint`}
          />
          <FieldDescription id={`${id}-code-hint`}>{t("codeHint")}</FieldDescription>
          <FieldError id={`${id}-code-error`}>{errors.code}</FieldError>
        </Field>
      </FieldGroup>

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
        <Button type="submit" loading={create.isPending}>
          {create.isPending ? t("creating") : t("create")}
        </Button>
      </DialogFooter>
    </form>
  );
}
