/**
 * Duration conversion and display for settings with a time unit.
 *
 * A setting stores its value in the unit its spec declares; the dashboard only
 * changes how a person enters and reads that number. Keeping the arithmetic
 * here gives the duration field, the retention editor and the settings page
 * one copy of the unit table and the rounding rule.
 */

export const DURATION_UNITS = [
  "milliseconds",
  "seconds",
  "minutes",
  "hours",
  "days",
  "weeks",
] as const;

export type DurationUnit = (typeof DURATION_UNITS)[number];

const MS_PER_UNIT: Readonly<Record<DurationUnit, number>> = Object.freeze({
  milliseconds: 1,
  seconds: 1_000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 604_800_000,
});

const UNIT_LABELS: Readonly<Record<DurationUnit, readonly [string, string]>> = Object.freeze({
  milliseconds: ["millisecond", "milliseconds"],
  seconds: ["second", "seconds"],
  minutes: ["minute", "minutes"],
  hours: ["hour", "hours"],
  days: ["day", "days"],
  weeks: ["week", "weeks"],
});

export function isDurationUnit(unit: string | null | undefined): unit is DurationUnit {
  return typeof unit === "string" && (DURATION_UNITS as readonly string[]).includes(unit);
}

export function durationUnitLabel(unit: DurationUnit, amount = 2): string {
  const labels = UNIT_LABELS[unit];
  return amount === 1 ? labels[0] : labels[1];
}

/** Remove floating-point noise from a conversion without losing a real fraction. */
function snap(value: number): number {
  const rounded = Math.round(value);
  if (Math.abs(value - rounded) < 1e-6) return rounded;
  return Math.round(value * 1e6) / 1e6;
}

export function convertDuration(value: number, from: DurationUnit, to: DurationUnit): number {
  return snap((value * MS_PER_UNIT[from]) / MS_PER_UNIT[to]);
}

export function formatDurationAmount(value: number): string {
  return Number.isFinite(value) ? String(snap(value)) : "";
}

function isCleanAmount(amount: number): boolean {
  const scaled = amount * 100;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/**
 * The amount to show after switching the selector to another unit, or null when
 * converting would only produce a long fraction; the control then clears the
 * amount for the person to type in the unit they chose.
 */
export function convertForDisplay(
  value: number,
  baseUnit: DurationUnit,
  targetUnit: DurationUnit,
): string | null {
  const converted = convertDuration(value, baseUnit, targetUnit);
  if (converted < 0 || !isCleanAmount(converted)) return null;
  return formatDurationAmount(converted);
}

/**
 * The units a selector may offer for a base unit and a maximum.
 *
 * Only the stored unit and larger ones are offered, and a larger unit appears
 * only when at least one of it fits under `max`; a weeks option for a one-day
 * ceiling would never produce a valid value. `weeks` is the ceiling because
 * the calendar-length units above it are not fixed durations.
 */
export function availableDurationUnits(
  baseUnit: DurationUnit,
  max: number | null | undefined,
): DurationUnit[] {
  const baseMs = MS_PER_UNIT[baseUnit];
  return DURATION_UNITS.filter((unit) => {
    const unitMs = MS_PER_UNIT[unit];
    if (unitMs < baseMs) return false;
    if (unit === baseUnit) return true;
    return max === null || max === undefined || max * baseMs >= unitMs;
  });
}

/**
 * The most readable unit for an existing value: the largest offered unit in
 * which the value is at least one and has at most two decimal places. A value
 * that never satisfies that stays in its stored unit rather than being rounded
 * into a different duration.
 */
export function defaultDurationUnit(
  value: number | null | undefined,
  baseUnit: DurationUnit,
  max?: number | null,
): DurationUnit {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return baseUnit;
  }
  const choices = availableDurationUnits(baseUnit, max);
  for (let index = choices.length - 1; index >= 0; index -= 1) {
    const unit = choices[index];
    if (unit === undefined) continue;
    const amount = convertDuration(value, baseUnit, unit);
    if (amount >= 1 && isCleanAmount(amount)) return unit;
  }
  return baseUnit;
}

export function formatDuration(value: number, baseUnit: DurationUnit): string {
  const unit = defaultDurationUnit(value, baseUnit);
  const amount = convertDuration(value, baseUnit, unit);
  return `${formatDurationAmount(amount)} ${durationUnitLabel(unit, amount)}`;
}

/** `15 minutes (900 seconds)` when a friendlier unit changed the number. */
export function formatDurationWithBase(value: number, baseUnit: DurationUnit): string {
  const friendly = formatDuration(value, baseUnit);
  const stored = `${formatDurationAmount(value)} ${durationUnitLabel(baseUnit, value)}`;
  return friendly === stored ? friendly : `${friendly} (${stored})`;
}

export function formatDurationBounds(
  min: number | null | undefined,
  max: number | null | undefined,
  baseUnit: DurationUnit,
): string | null {
  const low = min === null || min === undefined ? null : formatDuration(min, baseUnit);
  const high = max === null || max === undefined ? null : formatDuration(max, baseUnit);
  if (low !== null && high !== null) return `Allowed: ${low} – ${high}`;
  if (low !== null) return `Minimum: ${low}`;
  if (high !== null) return `Maximum: ${high}`;
  return null;
}

export type DurationParse =
  | { ok: false; reason: "empty" | "not-a-number" | "fractional-base" }
  | { ok: true; value: number };

export function parseDurationAmount(
  text: string,
  displayUnit: DurationUnit,
  baseUnit: DurationUnit,
  integer: boolean,
): DurationParse {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: false, reason: "empty" };
  const amount = Number(trimmed);
  if (!Number.isFinite(amount)) return { ok: false, reason: "not-a-number" };
  const value = convertDuration(amount, displayUnit, baseUnit);
  if (integer && !Number.isInteger(value)) return { ok: false, reason: "fractional-base" };
  return { ok: true, value };
}

export interface DurationBounds {
  readonly min?: number | null;
  readonly max?: number | null;
  readonly integer?: boolean;
}

export function durationBoundsProblem(
  value: number,
  bounds: DurationBounds,
  baseUnit: DurationUnit,
): string | null {
  if (bounds.min !== undefined && bounds.min !== null && value < bounds.min) {
    return `Must be at least ${formatDurationWithBase(bounds.min, baseUnit)}.`;
  }
  if (bounds.max !== undefined && bounds.max !== null && value > bounds.max) {
    return `Must be at most ${formatDurationWithBase(bounds.max, baseUnit)}.`;
  }
  return null;
}

export function durationDraftProblem(
  text: string,
  displayUnit: DurationUnit,
  baseUnit: DurationUnit,
  bounds: DurationBounds,
): string | null {
  const parsed = parseDurationAmount(text, displayUnit, baseUnit, bounds.integer === true);
  if (!parsed.ok) {
    if (parsed.reason === "empty") return "A duration is required.";
    if (parsed.reason === "not-a-number") return "Enter a number for the duration.";
    return `Enter a whole number of ${durationUnitLabel(baseUnit, 2)}.`;
  }
  return durationBoundsProblem(parsed.value, bounds, baseUnit);
}

export interface DurationPreset {
  /** The duration in the setting's base unit. */
  readonly value: number;
  readonly amount: number;
  readonly unit: DurationUnit;
  readonly label: string;
}

const PRESET_MS: readonly number[] = [
  1_000,
  5_000,
  15_000,
  30_000,
  60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  3_600_000,
  6 * 3_600_000,
  12 * 3_600_000,
  86_400_000,
  3 * 86_400_000,
  7 * 86_400_000,
  14 * 86_400_000,
  30 * 86_400_000,
  90 * 86_400_000,
  365 * 86_400_000,
];

/**
 * Quick choices for a duration setting, limited to values inside its bounds.
 * Smaller-than-base choices are omitted because a days setting is not improved
 * by a seconds shortcut; when there are still many, the larger end is kept so
 * a one-day ceiling offers minutes through a day, not seconds through an hour.
 */
export function durationPresets(
  baseUnit: DurationUnit,
  min: number | null | undefined,
  max: number | null | undefined,
): DurationPreset[] {
  const baseMs = MS_PER_UNIT[baseUnit];
  const allowed = PRESET_MS.filter((ms) => {
    if (ms < baseMs) return false;
    const value = ms / baseMs;
    if (!Number.isInteger(value)) return false;
    if (min !== null && min !== undefined && value < min) return false;
    if (max !== null && max !== undefined && value > max) return false;
    return true;
  });
  const shown = allowed.length > 8 ? allowed.slice(-8) : allowed;
  return shown.map((ms) => {
    const value = ms / baseMs;
    const unit = defaultDurationUnit(value, baseUnit, max);
    const amount = convertDuration(value, baseUnit, unit);
    return {
      value,
      amount,
      unit,
      label: `${formatDurationAmount(amount)} ${durationUnitLabel(unit, amount)}`,
    };
  });
}

/** Elapsed wall-clock time for a running job: `42s` or `1m 07s`. */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds}s` : `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}
