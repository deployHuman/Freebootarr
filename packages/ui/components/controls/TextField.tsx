"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { describedBy, FieldFrame } from "./FieldFrame";

export interface TextFieldProps {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "url" | "password";
  allowEmpty?: boolean;
  placeholder?: string;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

/** A string field, with the blank rule the setting actually declares. */
export function TextField({
  label,
  value,
  onChange,
  type = "text",
  allowEmpty = false,
  placeholder,
  disabled = false,
  error = null,
  hint = null,
}: TextFieldProps) {
  const id = useId();
  const blank = value.trim().length === 0;
  const shownError = error ?? (blank && !allowEmpty ? "A value is required." : null);

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError}>
      <input
        id={id}
        type={type}
        className="input"
        value={value}
        placeholder={placeholder}
        autoComplete={type === "password" ? "off" : undefined}
        disabled={disabled}
        aria-invalid={shownError !== null || undefined}
        aria-describedby={describedBy(id, hint, shownError)}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  );
}
