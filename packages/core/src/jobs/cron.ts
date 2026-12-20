/**
 * A deliberately small cron subset, evaluated in UTC.
 *
 * Five fields — minute, hour, day of month, month, day of week — with `*`, a
 * number, a step (star slash n) and comma lists. No ranges, no names, no `L`,
 * no `?`. A schedule language is a configuration surface: every token added is
 * a token that has to be tested and explained, and the four tokens here cover
 * "every fifteen minutes" and "at 03:00 daily", which is what a media service
 * needs.
 *
 * UTC rather than the host's local zone is the one choice that makes the
 * answer reproducible: two hosts with different `TZ` values must compute the
 * same next due time, or a failover changes when jobs run.
 *
 * The parser refuses what it does not understand with `UnsupportedCronError`
 * instead of guessing. A schedule that silently means "never" is worse than a
 * startup failure that names the expression.
 */

import { MS_PER_DAY, MS_PER_MINUTE } from "../time.js";

const DAY_MINUTES = MS_PER_DAY / MS_PER_MINUTE;
/** Five years covers a leap day with margin; longer gaps are unsatisfiable. */
const MAX_DAYS = 366 * 5 + 2;

export class UnsupportedCronError extends Error {
  readonly expression: string;

  constructor(expression: string, message: string) {
    super(message);
    this.name = "UnsupportedCronError";
    this.expression = expression;
  }

  static is(error: unknown): error is UnsupportedCronError {
    return error instanceof UnsupportedCronError;
  }
}

interface CronSpec {
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly daysOfMonth: readonly number[];
  readonly months: readonly number[];
  readonly daysOfWeek: readonly number[];
  readonly dayOfMonthRestricted: boolean;
  readonly dayOfWeekRestricted: boolean;
}

interface FieldBounds {
  readonly name: string;
  readonly min: number;
  readonly max: number;
}

const FIELDS: readonly FieldBounds[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 6 },
];

function parseField(raw: string, bounds: FieldBounds, expression: string): number[] {
  const values = new Set<number>();
  const terms = raw.split(",");
  for (const term of terms) {
    if (term.length === 0) {
      throw new UnsupportedCronError(expression, `empty term in ${bounds.name}`);
    }

    let start: number;
    let step: number;
    let matched: RegExpExecArray | null;

    if (term === "*") {
      start = bounds.min;
      step = 1;
    } else if ((matched = /^\*\/(\d+)$/.exec(term)) !== null) {
      const size = Number(matched[1]);
      if (!Number.isInteger(size) || size < 1 || size > bounds.max) {
        throw new UnsupportedCronError(
          expression,
          `step in ${bounds.name} must be between 1 and ${bounds.max}`,
        );
      }
      start = bounds.min;
      step = size;
    } else if (/^\d+$/.test(term)) {
      const value = Number(term);
      if (value < bounds.min || value > bounds.max) {
        throw new UnsupportedCronError(
          expression,
          `${bounds.name} values must be between ${bounds.min} and ${bounds.max}`,
        );
      }
      // A bare number is one value, not the start of a run to the maximum.
      values.add(value);
      continue;
    } else {
      throw new UnsupportedCronError(
        expression,
        `${bounds.name} does not understand "${term}" (only *, n, */n and comma lists)`,
      );
    }

    for (let value = start; value <= bounds.max; value += step) values.add(value);
  }

  return [...values].sort((left, right) => left - right);
}

function daysInMonth(month: number): number {
  if (month === 2) return 29; // a leap year exists in every five-year window
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function parseCron(expression: string): CronSpec {
  if (typeof expression !== "string" || expression.trim().length === 0) {
    throw new UnsupportedCronError(String(expression), "a cron expression must be five fields");
  }

  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new UnsupportedCronError(expression, "a cron expression must have five fields");
  }

  const [minuteText, hourText, dayOfMonthText, monthText, dayOfWeekText] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];

  const spec: CronSpec = {
    minutes: parseField(minuteText, FIELDS[0] as FieldBounds, expression),
    hours: parseField(hourText, FIELDS[1] as FieldBounds, expression),
    daysOfMonth: parseField(dayOfMonthText, FIELDS[2] as FieldBounds, expression),
    months: parseField(monthText, FIELDS[3] as FieldBounds, expression),
    daysOfWeek: parseField(dayOfWeekText, FIELDS[4] as FieldBounds, expression),
    dayOfMonthRestricted: dayOfMonthText !== "*",
    dayOfWeekRestricted: dayOfWeekText !== "*",
  };

  // A day-of-month that no allowed month contains can never match. Refusing it
  // here is the difference between a startup error and a job that never runs.
  if (spec.dayOfMonthRestricted) {
    const possible = spec.months.some((month) =>
      spec.daysOfMonth.some((day) => day <= daysInMonth(month)),
    );
    if (!possible) {
      throw new UnsupportedCronError(expression, "no day of month exists in the allowed months");
    }
  }

  return spec;
}

function dayMatches(spec: CronSpec, month: number, dayOfMonth: number, dayOfWeek: number): boolean {
  if (!spec.months.includes(month)) return false;
  const dom = spec.daysOfMonth.includes(dayOfMonth);
  const dow = spec.daysOfWeek.includes(dayOfWeek);
  // The conventional reading: when both day fields are restricted, either one
  // may satisfy the day. When one is `*`, the restricted field decides.
  if (spec.dayOfMonthRestricted && spec.dayOfWeekRestricted) return dom || dow;
  return dom && dow;
}

/**
 * The first minute strictly after `from` at which `expression` fires, in epoch
 * milliseconds. Pure: no clock, no timer, no ambient timezone.
 */
export function nextDue(expression: string, from: number): number {
  if (typeof from !== "number" || !Number.isFinite(from)) {
    throw new TypeError("from must be a finite epoch-millisecond value");
  }

  const spec = parseCron(expression);
  const firstDay = Math.floor(from / MS_PER_DAY);
  const firstMinuteOfFirstDay = Math.floor(from / MS_PER_MINUTE) - firstDay * DAY_MINUTES + 1;

  for (let offset = 0; offset <= MAX_DAYS; offset += 1) {
    const dayIndex = firstDay + offset;
    const dayStart = dayIndex * MS_PER_DAY;
    const date = new Date(dayStart);
    const month = date.getUTCMonth() + 1;
    const dayOfMonth = date.getUTCDate();
    const dayOfWeek = date.getUTCDay();

    if (!dayMatches(spec, month, dayOfMonth, dayOfWeek)) continue;

    const earliestMinute = offset === 0 ? firstMinuteOfFirstDay : 0;
    for (const hour of spec.hours) {
      for (const minute of spec.minutes) {
        const minuteOfDay = hour * 60 + minute;
        if (minuteOfDay < earliestMinute) continue;
        return dayStart + minuteOfDay * MS_PER_MINUTE;
      }
    }
  }

  throw new UnsupportedCronError(expression, "the expression never matches");
}
