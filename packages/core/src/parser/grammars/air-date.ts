/**
 * The air-date grammar: recognises calendar dates in single tokens and in
 * three-token forms, and refuses dates that cannot exist or sit too far ahead
 * of the supplied reference clock.
 */

import type { AirDate, Ambiguity } from "../types.js";
import { trimWord, type Token } from "../tokens.js";
import {
  DECLINE,
  markerSpan,
  matched,
  pad,
  refuse,
  type GrammarInput,
  type GrammarOutcome,
} from "./shared.js";

function makeAirDate(year: number, month: number, day: number): AirDate | null {
  if (year < 1970 || year > 2099) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (
    stamp.getUTCFullYear() !== year ||
    stamp.getUTCMonth() !== month - 1 ||
    stamp.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function tooFarAhead(date: AirDate, now?: Date): boolean {
  if (now === undefined) return false;
  const value = Date.UTC(date.year, date.month - 1, date.day);
  const reference = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return value > reference + 14 * 24 * 60 * 60 * 1000;
}

interface DateReading {
  readonly date: AirDate;
  readonly ambiguous?: Ambiguity;
  readonly assumption?: string;
}

function interpretDayMonth(first: number, second: number, year: number): DateReading | null {
  if (first > 12 && second > 12) return null;

  if (first > 12) {
    const date = makeAirDate(year, second, first);
    return date === null ? null : { date };
  }

  if (second > 12) {
    const date = makeAirDate(year, first, second);
    return date === null ? null : { date };
  }

  const dayFirst = makeAirDate(year, second, first);
  const monthFirst = makeAirDate(year, first, second);

  if (dayFirst === null && monthFirst === null) return null;
  if (dayFirst === null) {
    return monthFirst === null ? null : { date: monthFirst };
  }
  if (monthFirst === null) return { date: dayFirst };
  if (first === second) return { date: dayFirst };

  return {
    date: dayFirst,
    assumption:
      "day-first order assumed for a numeric date whose components could be month or day",
    ambiguous: {
      field: "airDate",
      detail: "month/day order is ambiguous because both components are 12 or less",
      readings: [
        `${dayFirst.year}-${pad(dayFirst.month)}-${pad(dayFirst.day)} (day-first: first number is the day)`,
        `${monthFirst.year}-${pad(monthFirst.month)}-${pad(monthFirst.day)} (month-first: first number is the month)`,
      ],
    },
  };
}

function withFutureGuard(reading: DateReading, now?: Date): GrammarOutcome | null {
  if (tooFarAhead(reading.date, now)) {
    return refuse(
      "invalid-date",
      "date is more than two weeks ahead of the supplied reference date",
    );
  }
  return null;
}

function dateMatch(
  input: GrammarInput,
  markerTokens: readonly Token[],
  matchText: string,
  reading: DateReading,
): GrammarOutcome {
  const guard = withFutureGuard(reading, input.now);
  if (guard !== null) return guard;

  const span = markerSpan(markerTokens);
  if (span === undefined) return DECLINE;

  return matched({
    grammar: "air-date",
    match: matchText,
    consumed: markerTokens.map((token) => token.raw),
    assumptions: [
      ...(reading.assumption === undefined ? [] : [reading.assumption]),
      ...(input.now === undefined
        ? ["no reference date supplied; future-date guard skipped"]
        : []),
    ],
    markerFrom: span.from,
    markerTo: span.to,
    seasons: [],
    episodes: [],
    airDate: reading.date,
    special: false,
    split: false,
    miniSeries: false,
    seasonAssumed: false,
    ambiguous: reading.ambiguous === undefined ? [] : [reading.ambiguous],
  });
}

const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12,
  december: 12,
};

function monthFromWord(text: string): number | undefined {
  return MONTH_NAMES[trimWord(text).toLowerCase()];
}

export function matchAirDate(input: GrammarInput): GrammarOutcome {
  const { active } = input;

  for (const token of active) {
    const text = trimWord(token.text);

    const yearFirst = /^(\d{4})[.\-/_](\d{1,2})[.\-/_](\d{1,2})$/.exec(text);
    if (yearFirst) {
      const date = makeAirDate(Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3]));
      if (date === null) {
        return refuse("invalid-date", `impossible date in ${token.raw}`);
      }
      return dateMatch(input, [token], token.raw, { date });
    }

    const yearLast = /^(\d{1,2})[.\-/_](\d{1,2})[.\-/_](\d{4})$/.exec(text);
    if (yearLast) {
      const reading = interpretDayMonth(
        Number(yearLast[1]),
        Number(yearLast[2]),
        Number(yearLast[3]),
      );
      if (reading === null) return refuse("invalid-date", `impossible date in ${token.raw}`);
      return dateMatch(input, [token], token.raw, reading);
    }

    const shortYear = /^(\d{2})[.\-/_](\d{2})[.\-/_](\d{2})$/.exec(text);
    if (shortYear) {
      const first = Number(shortYear[1]);
      const year = first <= 69 ? 2000 + first : 1900 + first;
      const date = makeAirDate(year, Number(shortYear[2]), Number(shortYear[3]));
      if (date === null) return refuse("invalid-date", `impossible date in ${token.raw}`);
      return dateMatch(input, [token], token.raw, { date });
    }

    const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    if (compact && Number(compact[1]) >= 1970 && Number(compact[1]) <= 2099) {
      const date = makeAirDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
      if (date === null) return refuse("invalid-date", `impossible date in ${token.raw}`);
      return dateMatch(input, [token], token.raw, { date });
    }
  }

  for (let index = 0; index + 2 < active.length; index += 1) {
    const first = active[index];
    const second = active[index + 1];
    const third = active[index + 2];
    if (first === undefined || second === undefined || third === undefined) continue;
    const a = trimWord(first.text);
    const b = trimWord(second.text);
    const c = trimWord(third.text);
    const tokens = [first, second, third] as const;
    const matchText = `${first.raw} ${second.raw} ${third.raw}`;

    if (/^\d{4}$/.test(a) && /^\d{1,2}$/.test(b) && /^\d{1,2}$/.test(c)) {
      const date = makeAirDate(Number(a), Number(b), Number(c));
      if (date === null) return refuse("invalid-date", `impossible date in ${matchText}`);
      return dateMatch(input, tokens, matchText, { date });
    }

    if (/^\d{1,2}$/.test(a) && /^\d{1,2}$/.test(b) && /^\d{4}$/.test(c)) {
      const reading = interpretDayMonth(Number(a), Number(b), Number(c));
      if (reading === null) return refuse("invalid-date", `impossible date in ${matchText}`);
      return dateMatch(input, tokens, matchText, reading);
    }

    const month = monthFromWord(b);
    if (/^\d{1,2}$/.test(a) && month !== undefined && /^\d{4}$/.test(c)) {
      const date = makeAirDate(Number(c), month, Number(a));
      if (date === null) return refuse("invalid-date", `impossible date in ${matchText}`);
      return dateMatch(input, tokens, matchText, { date });
    }

    const firstMonth = monthFromWord(a);
    if (firstMonth !== undefined && /^\d{1,2}$/.test(b) && /^\d{4}$/.test(c)) {
      const date = makeAirDate(Number(c), firstMonth, Number(b));
      if (date === null) return refuse("invalid-date", `impossible date in ${matchText}`);
      return dateMatch(input, tokens, matchText, { date });
    }

    if (/^\d{4}$/.test(a)) {
      const secondMonth = monthFromWord(b);
      if (secondMonth !== undefined && /^\d{1,2}$/.test(c)) {
        const date = makeAirDate(Number(a), secondMonth, Number(c));
        if (date === null) return refuse("invalid-date", `impossible date in ${matchText}`);
        return dateMatch(input, tokens, matchText, { date });
      }
    }
  }

  return DECLINE;
}
