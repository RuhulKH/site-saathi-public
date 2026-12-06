"use client";

import { SITE_CODE_PATTERN, SITE_NAME_MAX } from "@site-saathi/api/modules/maps/rules";
import { detailsReadOf, SITE_SLUG_MAX, SITE_SLUG_PATTERN } from "@site-saathi/api/modules/sites/rules";
import { FieldGroup } from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "@/utils/trpc";

import { focusFirst, TextField, useRefreshProfile, useSaveFailure } from "./edit-fields";
import { EditSurface } from "./edit-surface";
import type { SiteProfile } from "./profile-screen";

type Errors = { name?: string; code?: string; slug?: string };

export type EditorProps = {
  siteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * The Details sheet (spec 0012, AC-3): the name any time until Closed, the code until the site's first booking or
 * payment, and the launch page address only while Draft. A frozen field shows why instead of taking input; the
 * server's `slug_taken`, `code_taken`, and the freezes come back on their field, keeping what was typed.
 */
export function DetailsEditor({
  siteId,
  site,
  admin,
  open,
  onOpenChange,
}: EditorProps & {
  site: SiteProfile["site"];
  admin: { codeFrozen: boolean; slugFrozen: boolean };
}) {
  const t = useTranslations("siteProfile");
  const trpc = useTRPC();
  const router = useRouter();
  const refresh = useRefreshProfile();
  const failure = useSaveFailure();
  const id = useId();
  const [expected, setExpected] = useState(() => detailsReadOf(site));
  const [values, setValues] = useState(expected);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation(trpc.sites.updateProfile.mutationOptions());
  const ids = { name: `${id}-name`, code: `${id}-code`, slug: `${id}-slug` };

  const show = (next: Errors) => {
    setErrors(next);
    focusFirst([next.name && ids.name, next.code && ids.code, next.slug && ids.slug]);
  };

  const submit = () => {
    setProblem(null);
    const name = values.name.trim();
    const code = values.code.trim().toUpperCase();
    const slug = values.slug.trim().toLowerCase();
    const next: Errors = {
      ...(name === "" ? { name: t("details.nameRequired") } : {}),
      ...(SITE_CODE_PATTERN.test(code) ? {} : { code: t("details.codeInvalid") }),
      ...(slug.length <= SITE_SLUG_MAX && SITE_SLUG_PATTERN.test(slug) ? {} : { slug: t("details.slugInvalid") }),
    };
    show(next);
    if (Object.keys(next).length > 0) return;

    save.mutate(
      { siteId, card: "details", expected, values: { name, code, slug } },
      {
        onSuccess: (result) => {
          switch (result.outcome) {
            case "saved":
              toast.success(t("edit.saved", { card: t("details.title") }));
              refresh();
              // The site switcher and the shell show the name from the server render.
              router.refresh();
              onOpenChange(false);
              return;
            case "stale":
              if (result.current.card === "details") {
                setExpected(result.current.values);
                setValues(result.current.values);
              }
              setErrors({});
              setProblem(t("edit.stale"));
              refresh();
              return;
            case "slug_frozen":
              show({ slug: t("details.slugFrozen") });
              refresh();
              return;
            case "slug_taken":
              show({ slug: t("details.slugTaken") });
              return;
            case "code_frozen":
              show({ code: t("details.codeFrozen") });
              refresh();
              return;
            case "code_taken":
              show({ code: t("details.codeTaken") });
              return;
          }
        },
        onError: (error) => {
          setProblem(failure(error));
          refresh();
        },
      },
    );
  };

  return (
    <EditSurface
      open={open}
      onOpenChange={onOpenChange}
      title={t("details.editTitle")}
      description={t("details.editDescription")}
      problem={problem}
      saving={save.isPending}
      onSubmit={submit}
    >
      <FieldGroup>
        <TextField
          id={ids.name}
          label={t("details.name")}
          value={values.name}
          onChange={(name) => setValues({ ...values, name })}
          hint={t("details.nameHint")}
          error={errors.name}
          required
          maxLength={SITE_NAME_MAX}
          autoComplete="off"
        />
        <TextField
          id={ids.code}
          label={t("details.code")}
          value={values.code}
          onChange={(code) => setValues({ ...values, code: code.toUpperCase() })}
          hint={admin.codeFrozen ? t("details.codeFrozen") : t("details.codeHint")}
          error={errors.code}
          required
          disabled={admin.codeFrozen}
          maxLength={6}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="max-w-xs"
        />
        <TextField
          id={ids.slug}
          label={t("details.slug")}
          value={values.slug}
          onChange={(slug) => setValues({ ...values, slug: slug.toLowerCase() })}
          hint={admin.slugFrozen ? t("details.slugFrozen") : t("details.slugHint")}
          error={errors.slug}
          required
          disabled={admin.slugFrozen}
          maxLength={SITE_SLUG_MAX}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      </FieldGroup>
    </EditSurface>
  );
}
