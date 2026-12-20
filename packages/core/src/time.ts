/**
 * The duration units, declared once.
 *
 * Milliseconds are the unit every stored and computed interval uses, so the
 * conversion is written here instead of being re-typed as `60_000` in each
 * module. These are arithmetic facts, not operator settings: a timeout, a
 * retention window or a grace period is a number that belongs in `config/`;
 * the unit it is written in does not.
 */

export const MS_PER_SECOND = 1_000;
export const MS_PER_MINUTE = 60 * MS_PER_SECOND;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;

/** An instant from epoch milliseconds, as the ISO string stored on records. */
export function isoTime(at: number): string {
  return new Date(at).toISOString();
}

/**
 * Whether a string is an IANA time zone this runtime can format in.
 *
 * `Intl` is the authority — a hand-rolled list would be a second copy of a
 * database the platform already ships, and would accept a name the runtime then
 * refuses to format. Used by the settings validator, so a bad zone is a refused
 * write rather than a wrong date on every page.
 */
export function isValidTimeZone(value: string): boolean {
  if (value.trim().length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * The calendar day an instant falls on in one zone, as `YYYY-MM-DD`.
 *
 * Day buckets on an Overview cannot use SQLite's `date()`: it knows UTC and
 * the host zone, not the operator's `general.timezone`. Formatting through
 * `Intl` keeps every bucket, boundary and label on the same calendar the
 * person reading the page uses.
 */
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneParts(instantMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  let formatter = zoneFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    zoneFormatters.set(timeZone, formatter);
  }
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of formatter.formatToParts(new Date(instantMs))) {
    const value = Number(part.value);
    switch (part.type) {
      case "year":
        year = value;
        break;
      case "month":
        month = value;
        break;
      case "day":
        day = value;
        break;
      case "hour":
        hour = value;
        break;
      case "minute":
        minute = value;
        break;
      case "second":
        second = value;
        break;
      default:
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

function dayKeyOf(parts: { year: number; month: number; day: number }): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

/** The zone's offset from UTC at an instant, in milliseconds. */
function zoneOffsetMs(instantMs: number, timeZone: string): number {
  const parts = zoneParts(instantMs, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(instantMs / 1000) * MS_PER_SECOND;
}

/** The calendar day an instant falls on in `timeZone`, as `YYYY-MM-DD`. */
export function zonedDayKey(instant: Date | number, timeZone: string): string {
  const ms = typeof instant === "number" ? instant : instant.getTime();
  return dayKeyOf(zoneParts(ms, timeZone));
}

/**
 * The UTC instant at which the calendar day `dayKey` starts in `timeZone`.
 *
 * Most days this is one offset subtraction. When a zone moves its clocks at
 * midnight (or the offset guess lands on the wrong side of a transition), a
 * binary search finds the first millisecond whose zoned date is the target,
 * so a bucket boundary is never an hour off.
 */
export function zonedDayStartForKey(dayKey: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (match === null) throw new RangeError(`not a calendar day key: ${dayKey}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const guess = utcMidnight - zoneOffsetMs(utcMidnight + 12 * MS_PER_HOUR, timeZone);
  if (zonedDayKey(guess, timeZone) === dayKey && zonedDayKey(guess - 1, timeZone) < dayKey) {
    return new Date(guess);
  }
  let low = utcMidnight - 26 * MS_PER_HOUR;
  let high = utcMidnight + 26 * MS_PER_HOUR;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (zonedDayKey(middle, timeZone) < dayKey) low = middle + 1;
    else high = middle;
  }
  return new Date(low);
}

/** The UTC instant at which the local calendar day containing `instant` starts. */
export function zonedDayStart(instant: Date | number, timeZone: string): Date {
  const ms = typeof instant === "number" ? instant : instant.getTime();
  return zonedDayStartForKey(zonedDayKey(ms, timeZone), timeZone);
}

/** `dayKey` moved by whole calendar days, without zone arithmetic involved. */
export function shiftDayKey(dayKey: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (match === null) throw new RangeError(`not a calendar day key: ${dayKey}`);
  const shifted = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return shifted.toISOString().slice(0, 10);
}
