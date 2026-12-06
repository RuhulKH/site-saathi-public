"use client";

import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { isSiteClosed } from "@/lib/map-errors";
import { useTRPC } from "@/utils/trpc";

// Shared by the Site profile's edit sheets (spec 0012, AC-2): refreshing what the screen shows after a save, the
// words for a save that failed as a whole, focus after a removal, and a labelled text field whose hint and error
// reach screen readers.

/** Reads the profile and the site again, so the cards, the launch warnings, and the site's name catch up. */
export function useRefreshProfile(): () => void {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () => {
    for (const queryKey of [trpc.sites.profile.pathKey(), trpc.sites.get.pathKey()]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
}

/** A save the server refused as a whole: the site was closed meanwhile (AC-14), or the call failed. */
export function useSaveFailure(): (error: unknown) => string {
  const t = useTranslations("siteProfile.edit");
  return (error) => (isSiteClosed(error) ? t("closed") : t("failed"));
}

/** Moves focus to the first field the save marked, so a keyboard or screen reader user lands on it. */
export function focusFirst(ids: readonly (string | false | undefined)[]): void {
  const first = ids.find((id): id is string => typeof id === "string");
  if (first) document.getElementById(first)?.focus();
}

/**
 * Focuses an element once the next render is on screen, as a removed entry's neighbour. It moves in that render's
 * effect, not a frame later: when the focused button disappears, the dialog takes focus back on the next frame
 * (Base UI's `restoreFocus`), undoing any later move.
 */
export function useFocusAfterRender(): (id: string) => void {
  const target = useRef<string | null>(null);
  useEffect(() => {
    const id = target.current;
    if (!id) return;
    target.current = null;
    document.getElementById(id)?.focus();
  });
  return (id) => {
    target.current = id;
  };
}

type TextFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string | undefined;
  error?: string | undefined;
  required?: boolean;
  disabled?: boolean;
  maxLength?: number;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  autoComplete?: string;
  autoCapitalize?: string;
  spellCheck?: boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  className?: string;
};

/** One text input with its label, an optional hint, and an error tied to it through `aria-describedby`. */
export function TextField({
  id,
  label,
  value,
  onChange,
  hint,
  error,
  required,
  disabled,
  className,
  ...input
}: TextFieldProps) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ");
  return (
    <Field data-invalid={error ? true : undefined} className={className}>
      <FieldLabel htmlFor={id} required={required}>
        {label}
      </FieldLabel>
      <Input
        id={id}
        value={value}
        disabled={disabled}
        required={required}
        onChange={(event) => onChange(event.currentTarget.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...input}
      />
      {hint ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}
