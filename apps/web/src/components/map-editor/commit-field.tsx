"use client";

import { Field, FieldDescription, FieldError, FieldLabel } from "@site-saathi/ui/components/field";
import { Input } from "@site-saathi/ui/components/input";
import { useId, useState } from "react";

/**
 * A text field that applies its value on Enter or when focus leaves it, so each edit is one undo step.
 * `commit` returns an error message to keep the field open, or null when the value was applied.
 */
export function CommitField({
  label,
  hint,
  value,
  placeholder,
  disabled,
  commit,
  className,
  inputMode,
  hideLabel,
}: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  disabled: boolean;
  commit: (text: string) => string | null;
  className?: string;
  inputMode?: "decimal" | "numeric" | "text";
  /** Keeps the label for assistive tech only, as in a table row. */
  hideLabel?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    if (draft === null) return;
    const problem = commit(draft);
    setError(problem);
    if (problem === null) setDraft(null);
  };
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;

  return (
    <Field data-invalid={error ? true : undefined} className={className}>
      <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <Input
        id={id}
        value={draft ?? value}
        placeholder={placeholder}
        disabled={disabled}
        inputMode={inputMode}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === "Enter") apply();
          if (event.key === "Escape") {
            setDraft(null);
            setError(null);
          }
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {hint ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </Field>
  );
}
