"use client";

import { Calendar } from "@site-saathi/ui/components/calendar";
import { inputClasses } from "@site-saathi/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@site-saathi/ui/components/popover";
import { isoDateToLocal, localToIsoDate } from "@site-saathi/ui/lib/form-values";
import { cn } from "@site-saathi/ui/lib/utils";
import { CalendarDaysIcon } from "lucide-react";
import * as React from "react";

type DateInputProps = {
  /** Gives the native input this id; label it with `FieldLabel htmlFor` and `id`. */
  id: string;
  /** The label element's id, so the calendar trigger shares the label's name. */
  labelId: string;
  /** A calendar date as `YYYY-MM-DD`; `null` is empty. */
  value: string | null;
  onValueChange: (value: string | null) => void;
  /** Shown on the calendar trigger when empty (from messages). */
  placeholder: string;
  /** How the calendar trigger shows a chosen date (the app passes `formatDate`). */
  formatValue?: (value: string) => string;
  min?: string;
  max?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  onBlur?: () => void;
  className?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  /** Gallery only: pins the focus ring. */
  "data-preview"?: string;
  /** Locale and screen reader labels for the calendar, from the app. */
  calendarProps?: Pick<React.ComponentProps<typeof Calendar>, "locale" | "labels">;
};

/**
 * A calendar date. Touch devices (`pointer: coarse`, which includes the counter tablets) get the
 * native picker; a mouse or trackpad (`pointer: fine`) gets the calendar popover. The switch is a
 * CSS media query, so the server render already matches and nothing flashes.
 */
function DateInput({
  id,
  labelId,
  value,
  onValueChange,
  placeholder,
  formatValue = (v) => v,
  min,
  max,
  name,
  required,
  disabled,
  onBlur,
  className,
  calendarProps,
  ...aria
}: DateInputProps) {
  const [open, setOpen] = React.useState(false);
  const selected = value ? isoDateToLocal(value) : undefined;
  const bounds = [...(min ? [{ before: isoDateToLocal(min) }] : []), ...(max ? [{ after: isoDateToLocal(max) }] : [])];

  return (
    <div data-slot="date-input" className={cn("w-full", className)}>
      <input
        id={id}
        name={name}
        type="date"
        value={value ?? ""}
        min={min}
        max={max}
        required={required}
        disabled={disabled}
        onChange={(event) => onValueChange(event.currentTarget.value || null)}
        onBlur={onBlur}
        className={cn(inputClasses, "pointer-fine:hidden")}
        {...aria}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id={`${id}-calendar`}
          disabled={disabled}
          aria-labelledby={`${labelId} ${id}-calendar-value`}
          className={cn(
            inputClasses,
            "hidden cursor-default items-center justify-between gap-2 text-left pointer-fine:flex hover:bg-muted",
          )}
          onBlur={onBlur}
          {...aria}
        >
          <span id={`${id}-calendar-value`} className={cn(!value && "text-muted-foreground")}>
            {value ? formatValue(value) : placeholder}
          </span>
          <CalendarDaysIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-3">
          <Calendar
            mode="single"
            selected={selected}
            defaultMonth={selected ?? (min ? isoDateToLocal(min) : undefined)}
            disabled={bounds}
            onSelect={(date) => {
              onValueChange(date ? localToIsoDate(date) : null);
              setOpen(false);
            }}
            {...calendarProps}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

export { DateInput };
