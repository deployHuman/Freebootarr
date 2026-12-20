/**
 * Calendar periods and playlist names for media-server playlists.
 *
 * Months are calendar months in the instance's configured time zone, not UTC:
 * a person in Stockholm should see January's playlist start at local midnight.
 * The period carries both the month key used in storage and the UTC instants
 * the import query compares against.
 */

import { zonedDayKey, zonedDayStartForKey } from "../time.js";

const MONTH_NAMES: readonly string[] = Object.freeze([
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]);

export interface PlaylistPeriod {
  /** `YYYY-MM` in the configured time zone. */
  readonly key: string;
  readonly year: number;
  /** 1–12. */
  readonly month: number;
  /** e.g. `December 2026`. */
  readonly label: string;
  /** Inclusive UTC instant of the month's first local millisecond. */
  readonly start: string;
  /** Exclusive UTC instant of the next month's first local millisecond. */
  readonly end: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function playlistPeriodAt(nowMs: number, timeZone: string): PlaylistPeriod {
  const day = zonedDayKey(nowMs, timeZone);
  const [yearText, monthText] = day.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`could not read a calendar month from ${day}`);
  }
  const key = `${year}-${pad2(month)}`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const start = zonedDayStartForKey(`${key}-01`, timeZone).toISOString();
  const end = zonedDayStartForKey(`${nextYear}-${pad2(nextMonth)}-01`, timeZone).toISOString();
  return {
    key,
    year,
    month,
    label: `${MONTH_NAMES[month - 1] ?? String(month)} ${year}`,
    start,
    end,
  };
}

/** Shift a `YYYY-MM` key by a whole number of months. */
export function shiftPeriodKey(key: string, months: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (match === null) throw new RangeError(`not a month key: ${key}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new RangeError(`not a month key: ${key}`);
  const total = year * 12 + (month - 1) + months;
  const shiftedYear = Math.floor(total / 12);
  const shiftedMonth = ((total % 12) + 12) % 12;
  return `${shiftedYear}-${pad2(shiftedMonth + 1)}`;
}

/**
 * Resolve a playlist name template. Known tokens are substituted; an unknown
 * or unclosed token is an error rather than a playlist named `{bogus}`.
 */
export function renderPlaylistName(template: string, period: PlaylistPeriod): string {
  const rendered = template
    .replaceAll("{month}", MONTH_NAMES[period.month - 1] ?? String(period.month))
    .replaceAll("{month_number}", pad2(period.month))
    .replaceAll("{year}", String(period.year))
    .replaceAll("{period}", period.key);
  const leftover = /\{[^}]*\}?/.exec(rendered);
  if (leftover !== null) {
    throw new RangeError(`unknown playlist-name token ${leftover[0]}`);
  }
  const name = rendered.replace(/\s+/g, " ").trim();
  const problem = validatePlaylistName(name);
  if (problem !== null) throw new RangeError(problem);
  return name;
}

/** Null when the name is acceptable to a media server; otherwise the reason. */
export function validatePlaylistName(name: string): string | null {
  if (typeof name !== "string" || name.trim().length === 0) {
    return "a playlist name cannot be empty";
  }
  if (name.length > 200) return "a playlist name cannot be longer than 200 characters";
  if (/[\\/]/.test(name)) return "a playlist name cannot contain / or \\";
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    return "a playlist name cannot contain control characters";
  }
  return null;
}
