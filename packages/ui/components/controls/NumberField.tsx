"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { describedBy, FieldFrame } from "./FieldFrame";

export type NumericParse =
  | { ok: true; value: number }
  | { ok: false; reason: "empty" | "not-a-number" | "not-an-integer" };

/** Parse a numeric draft without rounding or clamping it. */
export function parseNumeric(text: string, integer = false): NumericParse {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, reason: "empty" };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { ok: false, reason: "not-a-number" };
  if (integer && !Number.isInteger(value)) return { ok: false, reason: "not-an-integer" };
  return { ok: true, value };
}

export interface NumberFieldProps {
  label: ReactNode;
  value: unknown;
  /** Page-owned in-progress text, so a half-typed `0.` is never rewritten. */
  text?: string | undefined;
  min?: number | null;
  max?: number | null;
  integer?: boolean;
  unit?: string | null;
  allowEmpty?: boolean;
  placeholder?: string;
  onChange: (value: number | null, text: string) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

function boundsProblem(
  value: number | null,
  min: number | null | undefined,
  max: number | null | undefined,
  integer: boolean,
  allowEmpty: boolean,
): string | null {
  if (value === null) return allowEmpty ? null : "A value is required.";
  if (integer && !Number.isInteger(value)) return "Enter a whole number.";
  if (min !== undefined && min !== null && value < min) return `Must be at least ${min}.`;
  if (max !== undefined && max !== null && value > max) return `Must be at most ${max}.`;
  return null;
}

/**
 * A bounded number.
 *
 * The input is `type=number` with the declared bounds, and the displayed text
 * is the page's draft when there is one. Nothing is rounded or clamped: the
 * raw text and its parsed value go to `onChange`, and an out-of-range or
 * half-typed value is reported rather than corrected.
 */
export function NumberField({
  label,
  value,
  text,
  min = null,
  max = null,
  integer = false,
  unit = null,
  allowEmpty = false,
  placeholder,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: NumberFieldProps) {
  const id = useId();
  const display =
    text !== undefined
      ? text
      : typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : "";

  const parsed = parseNumeric(display, integer);
  const localError = parsed.ok
    ? boundsProblem(parsed.value, min, max, integer, allowEmpty)
    : parsed.reason === "empty"
      ? allowEmpty
        ? null
        : "A value is required."
      : parsed.reason === "not-an-integer"
        ? "Enter a whole number."
        : "Enter a number.";
  const shownError = error ?? localError;
  const bounds =
    min !== null || max !== null
      ? `${min ?? "−∞"}–${max ?? "∞"}${unit !== null && unit.length > 0 ? ` ${unit}` : ""}`
      : null;
  const fullHint = [hint, bounds].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ") || null;

  return (
    <FieldFrame id={id} label={label} hint={fullHint} error={shownError}>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <input
          id={id}
          className="input"
          // A number input drops a half-typed `0.` from its value in the DOM,
          // which makes the page-owned draft impossible to keep. A decimal
          // text field with bounds checked in JS keeps the keystroke and still
          // refuses an out-of-range value.
          type="text"
          inputMode={integer ? "numeric" : "decimal"}
          pattern={integer ? "^-?[0-9]*$" : "^-?[0-9]*[.,]?[0-9]*$"}
          value={display}
          placeholder={placeholder}
          aria-invalid={localError !== null || undefined}
          aria-describedby={describedBy(id, fullHint, shownError)}
          disabled={disabled}
          onChange={(event) => {
            const raw = event.target.value;
            const next = parseNumeric(raw, integer);
            onChange(next.ok ? next.value : null, raw);
          }}
        />
        {unit !== null && unit.length > 0 && <span className="field-hint">{unit}</span>}
      </div>
    </FieldFrame>
  );
}
