import { isRecord } from "../json.js";
import { MS_PER_DAY } from "../time.js";

export function validateComponents(
  components: unknown,
): { ok: true } | { ok: false; errors: { path: string; message: string }[] } {
  if (!isRecord(components)) {
    return { ok: false, errors: [{ path: "components", message: "must be a plain object" }] };
  }
  const names = Object.keys(components);
  if (names.length === 0) {
    return { ok: false, errors: [{ path: "components", message: "must not be empty" }] };
  }

  const errors: { path: string; message: string }[] = [];
  for (const name of names) {
    const value = components[name];
    const path = `components.${name}`;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push({ path, message: "must be a finite number" });
    } else if (value < 0 || value > 1) {
      errors.push({ path, message: "must be between 0 and 1" });
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

function parseTime(value: unknown, field: string): number {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty date string`);
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new TypeError(`${field} is not a valid date: ${value}`);
  return time;
}

export function recencyComponent(
  releasedAt: string,
  today: string | Date,
  lookbackDays: number,
): number {
  const released = parseTime(releasedAt, "releasedAt");
  const now = today instanceof Date ? today.getTime() : parseTime(today, "today");
  if (!Number.isFinite(now)) throw new TypeError("today is not a valid date");
  if (typeof lookbackDays !== "number" || !Number.isFinite(lookbackDays) || lookbackDays <= 0) {
    throw new RangeError("lookbackDays must be a positive number");
  }

  const value = 1 - (now - released) / (2 * lookbackDays * MS_PER_DAY);
  return Math.min(1, Math.max(0.5, value));
}
