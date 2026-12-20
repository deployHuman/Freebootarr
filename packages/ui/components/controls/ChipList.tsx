"use client";

import { useId, useState } from "react";
import type { ReactNode } from "react";
import { canonicalGenre } from "../../lib/taste";
import { Button } from "../ui";
import { describedBy, FieldFrame } from "./FieldFrame";
import { parseNumeric } from "./NumberField";

export type ChipItemKind = "string" | "genre" | "number" | "integer";

export interface ChipListProps {
  label: ReactNode;
  values: readonly (string | number)[];
  itemKind?: ChipItemKind;
  /** Per-item bounds, shared by the add field and the saved values. */
  min?: number | null;
  max?: number | null;
  minItems?: number | null;
  unit?: string | null;
  onChange: (values: (string | number)[]) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
}

/**
 * A list of short values as removable chips.
 *
 * A genre item is canonicalised with the dashboard's one copy of the rule, and
 * a numeric item is parsed with the same helper the number field uses, so a
 * typed `Doom Metal` and a stored `doom metal` are one chip and an out-of-range
 * number is refused instead of being clamped. Every edit returns the whole
 * array; the control never writes anything.
 */
export function ChipList({
  label,
  values,
  itemKind = "string",
  min = null,
  max = null,
  minItems = null,
  unit = null,
  onChange,
  disabled = false,
  error = null,
  hint = null,
}: ChipListProps) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const required = Math.max(0, minItems ?? 0);
  const canRemove = values.length > required;
  const itemError =
    values.length < required
      ? `At least ${required} ${required === 1 ? "value is" : "values are"} required.`
      : null;
  const shownError = error ?? localError ?? itemError;

  function add(): void {
    const raw = draft.trim();
    if (raw === "") return;

    let next: string | number;
    if (itemKind === "genre") {
      next = canonicalGenre(raw);
    } else if (itemKind === "number" || itemKind === "integer") {
      const parsed = parseNumeric(raw, itemKind === "integer");
      if (!parsed.ok) {
        setLocalError(
          parsed.reason === "not-an-integer" ? "Enter a whole number." : "Enter a number.",
        );
        return;
      }
      if (min !== null && parsed.value < min) {
        setLocalError(`Must be at least ${min}.`);
        return;
      }
      if (max !== null && parsed.value > max) {
        setLocalError(`Must be at most ${max}.`);
        return;
      }
      next = parsed.value;
    } else {
      next = raw;
    }

    const key = String(next);
    if (values.some((existing) => String(existing) === key)) {
      setLocalError(`${key} is already in the list.`);
      setDraft("");
      return;
    }

    setLocalError(null);
    setDraft("");
    onChange([...values, next]);
  }

  function remove(index: number): void {
    if (!canRemove) return;
    setLocalError(null);
    onChange(values.filter((_, position) => position !== index));
  }

  return (
    <FieldFrame id={id} label={label} hint={hint} error={shownError} group>
      {values.length > 0 && (
        <ul className="chips" aria-labelledby={`${id}-label`}>
          {values.map((item, index) => (
            <li key={`${String(item)}-${index}`} className="chip">
              <span>
                {String(item)}
                {unit !== null && unit.length > 0 && typeof item === "number" ? ` ${unit}` : ""}
              </span>
              <button
                type="button"
                aria-label={`Remove ${String(item)}`}
                title={canRemove ? undefined : `At least ${required} required`}
                disabled={disabled || !canRemove}
                onClick={() => remove(index)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="row" style={{ alignItems: "stretch" }}>
        <input
          id={id}
          className="input"
          type="text"
          pattern={
            itemKind === "integer"
              ? "^-?[0-9]*$"
              : itemKind === "number"
                ? "^-?[0-9]*[.,]?[0-9]*$"
                : undefined
          }
          aria-label={typeof label === "string" ? `Add ${label}` : "Add a value"}
          value={draft}
          placeholder={
            itemKind === "number" || itemKind === "integer" ? "Add a number" : "Add a value"
          }
          inputMode={
            itemKind === "number" || itemKind === "integer"
              ? itemKind === "integer"
                ? "numeric"
                : "decimal"
              : undefined
          }
          aria-describedby={describedBy(id, hint, shownError)}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <Button small onClick={add} disabled={disabled || draft.trim() === ""}>
          Add
        </Button>
      </div>
    </FieldFrame>
  );
}
