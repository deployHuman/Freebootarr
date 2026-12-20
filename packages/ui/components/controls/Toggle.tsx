"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { FieldFrame } from "./FieldFrame";

export interface ToggleProps {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

/**
 * A boolean as a switch, not a text field.
 *
 * A native button is keyboard operable; Enter and Space are handled here and
 * their default click is prevented, so keyboard and pointer each toggle once.
 */
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: ToggleProps) {
  const id = useId();

  function toggle(): void {
    if (!disabled) onChange(!checked);
  }

  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <button
        type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={error !== null && error.length > 0 ? `${id}-error` : undefined}
        className="switch"
        disabled={disabled}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}
      >
        <span className="switch-track" aria-hidden="true">
          <span className="switch-knob" />
        </span>
        <span>{checked ? "On" : "Off"}</span>
      </button>
    </FieldFrame>
  );
}
