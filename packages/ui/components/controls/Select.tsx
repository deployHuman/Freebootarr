"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { describedBy, FieldFrame } from "./FieldFrame";

export interface SelectProps {
  label: ReactNode;
  value: string;
  /** The only values the server accepts; never widened by the control. */
  options: readonly string[];
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

/**
 * A closed set as a select.
 *
 * A stored value outside the list is rendered as a disabled, explicitly
 * invalid option and reported in the error slot. Silently showing the first
 * allowed value would make the control disagree with the stored setting.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: SelectProps) {
  const id = useId();
  const invalid = value.length > 0 && !options.includes(value);
  const shownError =
    error ?? (invalid ? `“${value}” is not one of the allowed values.` : null);

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError}>
      <select
        id={id}
        className="select"
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy(id, hint, shownError)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {value === "" && !options.includes("") && (
          <option value="" disabled>
            Choose…
          </option>
        )}
        {invalid && (
          <option value={value} disabled>
            {value} (invalid)
          </option>
        )}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}
