"use client";

import type { ReactNode } from "react";

/**
 * The label, hint and error slot every control shares.
 *
 * A composite control (chips, an id list, a map) labels a region rather than
 * one input, so `group` renders a span the region points at with
 * `aria-labelledby` instead of a `label` owning an input id.
 */
export function FieldFrame({
  id,
  label,
  hint,
  error,
  group = false,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  hint?: string | null;
  error?: string | null;
  group?: boolean;
  /** A control-specific styling hook on the `.field` wrapper. */
  className?: string | undefined;
  children: ReactNode;
}) {
  const hasHint = hint !== undefined && hint !== null && hint.length > 0;
  const hasError = error !== undefined && error !== null && error.length > 0;

  return (
    <div
      className={["field", className].filter((part): part is string => typeof part === "string" && part.length > 0).join(" ")}
      role={group ? "group" : undefined}
      aria-labelledby={group ? `${id}-label` : undefined}
    >
      {group ? (
        <span className="field-label" id={`${id}-label`}>
          {label}
        </span>
      ) : (
        <label className="field-label" id={`${id}-label`} htmlFor={id}>
          {label}
        </label>
      )}
      {children}
      {hasHint && (
        <span className="field-hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      {hasError && (
        <span className="field-error" id={`${id}-error`} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** The ids a control points `aria-describedby` at; absent when neither is set. */
export function describedBy(
  id: string,
  hint: string | null | undefined,
  error: string | null | undefined,
): string | undefined {
  const parts: string[] = [];
  if (hint !== undefined && hint !== null && hint.length > 0) parts.push(`${id}-hint`);
  if (error !== undefined && error !== null && error.length > 0) parts.push(`${id}-error`);
  return parts.length === 0 ? undefined : parts.join(" ");
}
