"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import {
  availableDurationUnits,
  convertDuration,
  convertForDisplay,
  defaultDurationUnit,
  durationBoundsProblem,
  durationDraftProblem,
  durationPresets,
  durationUnitLabel,
  formatDurationAmount,
  formatDurationBounds,
  isDurationUnit,
  parseDurationAmount,
  type DurationUnit,
} from "../../lib/duration";
import { describedBy, FieldFrame } from "./FieldFrame";
import styles from "./DurationField.module.css";

export interface DurationFieldProps {
  label: ReactNode;
  /** The stored value, in `unit`. */
  value: number | null;
  /** Page-owned amount draft, in `displayUnit`. */
  text?: string | undefined;
  /** The unit the setting is stored in. */
  unit: DurationUnit;
  /** Page-owned chosen unit; absent means the most readable unit for the value. */
  displayUnit?: DurationUnit | undefined;
  min?: number | null;
  max?: number | null;
  integer?: boolean;
  onChange: (value: number | null, text: string, displayUnit: DurationUnit) => void;
  disabled?: boolean;
  error?: string | null;
  hint?: string | null;
  /** Whether the quick choices and derived bounds hint show; compact rows reveal them on edit. */
  showHelpers?: boolean;
}

/**
 * A duration with the stored unit kept out of the person's way.
 *
 * The value sent to `onChange` is always in the setting's declared unit, while
 * the person types an amount beside a unit they choose (seconds through weeks)
 * and can pick a common value in one click. The amount input and unit select
 * are page-owned drafts, so a half-typed value survives another row's edit.
 */
export function DurationField({
  label,
  value,
  text,
  unit,
  displayUnit,
  min = null,
  max = null,
  integer = false,
  onChange,
  disabled = false,
  error = null,
  hint = null,
  showHelpers = true,
}: DurationFieldProps) {
  const id = useId();
  const units = availableDurationUnits(unit, max);
  const activeUnit: DurationUnit =
    isDurationUnit(displayUnit) && units.includes(displayUnit)
      ? displayUnit
      : defaultDurationUnit(value, unit, max);
  const display =
    text !== undefined
      ? text
      : value === null
        ? ""
        : formatDurationAmount(convertDuration(value, unit, activeUnit));
  const bounds = { min, max, integer };
  const parsed =
    text !== undefined
      ? parseDurationAmount(display, activeUnit, unit, integer)
      : value === null
        ? ({ ok: false, reason: "empty" } as const)
        : ({ ok: true, value } as const);
  const localError =
    text !== undefined
      ? durationDraftProblem(display, activeUnit, unit, bounds)
      : value === null
        ? "A duration is required."
        : durationBoundsProblem(value, bounds, unit);
  const shownError = error ?? localError;
  const storedSummary =
    parsed.ok && activeUnit !== unit
      ? `Stored as ${formatDurationAmount(parsed.value)} ${durationUnitLabel(unit, parsed.value)}`
      : null;
  const boundsHint = formatDurationBounds(min, max, unit);
  const derivedHint = showHelpers
    ? [storedSummary, boundsHint]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join(" · ")
    : null;
  const fullHint =
    [hint, derivedHint]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(" · ") || null;
  const presets = durationPresets(unit, min, max);
  const labelText = typeof label === "string" ? label : null;
  const unitLabel = `${labelText ?? "Duration"} unit`;
  const presetsLabel = `${labelText ?? "Duration"} quick choices`;

  function changeUnit(nextUnit: DurationUnit): void {
    const current = parseDurationAmount(display, activeUnit, unit, integer);
    if (!current.ok) {
      onChange(null, "", nextUnit);
      return;
    }
    const nextText = convertForDisplay(current.value, unit, nextUnit);
    onChange(nextText === null ? null : current.value, nextText ?? "", nextUnit);
  }

  return (
    <FieldFrame id={id} label={label} hint={fullHint} error={shownError}>
      <div className={styles.row}>
        <input
          id={id}
          className={`input ${styles.amount}`}
          type="text"
          inputMode="decimal"
          value={display}
          aria-invalid={shownError !== null || undefined}
          aria-describedby={describedBy(id, fullHint, shownError)}
          disabled={disabled}
          onChange={(event) => {
            const raw = event.target.value;
            const next = parseDurationAmount(raw, activeUnit, unit, integer);
            onChange(next.ok ? next.value : null, raw, activeUnit);
          }}
        />
        <select
          className={`select ${styles.unit}`}
          aria-label={unitLabel}
          aria-describedby={describedBy(id, fullHint, shownError)}
          value={activeUnit}
          disabled={disabled}
          onChange={(event) => {
            if (isDurationUnit(event.target.value)) changeUnit(event.target.value);
          }}
        >
          {units.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
      {showHelpers && presets.length > 0 && (
        <div className={styles.presets} role="group" aria-label={presetsLabel}>
          {presets.map((preset) => {
            const active = parsed.ok && parsed.value === preset.value;
            return (
              <button
                key={preset.label}
                type="button"
                className={`button small ghost ${styles.preset}${active ? ` ${styles.presetActive}` : ""}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() =>
                  onChange(preset.value, formatDurationAmount(preset.amount), preset.unit)
                }
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}
    </FieldFrame>
  );
}
