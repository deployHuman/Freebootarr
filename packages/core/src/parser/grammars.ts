/**
 * The grammar ladder.
 *
 * Order is the priority; there is no scoring between grammars. Each grammar
 * must either match, decline (let the next grammar try), or refuse hard. A hard
 * refusal exists because an impossible or descending range inside an otherwise
 * plausible candidate means the name is not trustworthy, and falling through
 * would trade a refusal for a confident wrong answer.
 *
 * The pipeline strips technical tokens once, before any grammar runs, so a
 * resolution or codec digit can never be read as an episode number.
 */

import type { AirDate, Ambiguity, GrammarId, RefusalReason } from "./types.js";
import { detectGroup, detectLeadingGroup } from "./group.js";
import { isTechnicalToken, isYearLike, trimWord, type Token } from "./tokens.js";

export interface GrammarInput {
  readonly tokens: readonly Token[];
  readonly active: readonly Token[];
  readonly titleFrom: number;
  readonly now?: Date | undefined;
}

export interface GrammarMatch {
  readonly grammar: GrammarId;
  readonly match: string;
  readonly consumed: readonly string[];
  readonly assumptions: readonly string[];
  readonly markerFrom: number;
  readonly markerTo: number;
  readonly seasons: readonly number[];
  readonly episodes: readonly number[];
  readonly absolute?: number | undefined;
  readonly absoluteRange?: readonly [number, number] | undefined;
  readonly airDate?: AirDate;
  readonly year?: number;
  readonly part?: number | undefined;
  readonly special: boolean;
  readonly split: boolean;
  readonly miniSeries: boolean;
  readonly seasonAssumed: boolean;
  readonly ambiguous: readonly Ambiguity[];
}

export type GrammarOutcome =
  | { readonly kind: "match"; readonly match: GrammarMatch }
  | { readonly kind: "refuse"; readonly reason: RefusalReason; readonly detail: string }
  | { readonly kind: "decline" };

const DECLINE: GrammarOutcome = { kind: "decline" };

function refuse(reason: RefusalReason, detail: string): GrammarOutcome {
  return { kind: "refuse", reason, detail };
}

function matched(match: GrammarMatch): GrammarOutcome {
  return { kind: "match", match };
}

export function leadingBracketEnd(tokens: readonly Token[]): number {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || token.bracket === "none") break;
    index += 1;
  }
  return index;
}

interface MarkerSpan {
  readonly from: number;
  readonly to: number;
}

/** First and last token positions of a marker list; `undefined` when the list is empty. */
function markerSpan(tokens: readonly Token[]): MarkerSpan | undefined {
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (first === undefined || last === undefined) return undefined;
  return { from: first.index, to: last.index + 1 };
}

function isSeparatorText(text: string): boolean {
  return /^[-~–—:|]+$/.test(text.trim());
}

function hasTitleBefore(tokens: readonly Token[], from: number, markerIndex: number): boolean {
  return tokens
    .slice(from, markerIndex)
    .some(
      (token) =>
        !isTechnicalToken(token) &&
        !isSeparatorText(token.text) &&
        /\p{L}|\p{N}/u.test(token.text),
    );
}

export function cleanTitle(tokens: readonly Token[], from: number, markerFrom: number): string {
  const words = tokens
    .slice(from, markerFrom)
    .filter((token) => !isTechnicalToken(token))
    .map((token) => token.raw);
  return words
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-~–—:|]+|[\s\-~–—:|]+$/g, "")
    .trim();
}

/** A token that only names a position; it can never be the title of a release. */
function isIdentityMarkerToken(token: Token): boolean {
  const text = trimWord(token.text);
  return (
    /^S\d{1,2}(?:E\d{1,3})?$/i.test(text) ||
    /^E(?:P)?\d{1,3}$/i.test(text) ||
    /^\d{1,4}$/.test(text) ||
    /^\d{1,4}\.\d{1,2}$/.test(text) ||
    /^\d{1,4}[-~]\d{1,4}$/.test(text)
  );
}

function hasWordTitle(tokens: readonly Token[], from: number, to: number): boolean {
  return tokens
    .slice(from, to)
    .some(
      (token) =>
        !isTechnicalToken(token) &&
        !isSeparatorText(token.text) &&
        !isIdentityMarkerToken(token) &&
        /\p{L}/u.test(token.text),
    );
}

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

export function pad(value: number): string {
  return value.toString().padStart(2, "0");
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

function hasDescending(values: readonly number[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    const current = values[index];
    const previous = values[index - 1];
    if (current !== undefined && previous !== undefined && current < previous) return true;
  }
  return false;
}

function expandRange(start: number, end: number, limit = 500): readonly number[] | null {
  if (end < start) return null;
  if (end - start > limit) return null;
  const values: number[] = [];
  for (let value = start; value <= end; value += 1) values.push(value);
  return values;
}

function multiMatch(
  _input: GrammarInput,
  token: Token,
  season: number,
  episodes: readonly number[],
  options: { split?: boolean } = {},
): GrammarOutcome {
  return matched({
    grammar: "multi-part",
    match: token.raw,
    consumed: [token.raw],
    assumptions: [],
    markerFrom: token.index,
    markerTo: token.index + 1,
    seasons: [season],
    episodes,
    special: season === 0 || episodes.includes(0),
    split: options.split === true,
    miniSeries: false,
    seasonAssumed: false,
    ambiguous: [],
  });
}

export function matchMultiPart(input: GrammarInput): GrammarOutcome {
  const { active } = input;

  for (let index = 0; index < active.length; index += 1) {
    const token = active[index];
    if (token === undefined) continue;
    const text = trimWord(token.text);

    const repeated = /^S(\d{1,2})E(\d{1,3})[-~]S(\d{1,2})E(\d{1,3})$/i.exec(text);
    if (repeated) {
      if (Number(repeated[1]) !== Number(repeated[3])) return DECLINE;
      const start = Number(repeated[2]);
      const end = Number(repeated[4]);
      const expanded = expandRange(start, end);
      if (expanded === null) {
        return refuse("descending-range", `episode range ${token.raw} descends or is too large`);
      }
      return multiMatch(input, token, Number(repeated[1]), expanded);
    }

    const range = /^S(\d{1,2})E(\d{1,3})[-~]E?(\d{1,3})$/i.exec(text);
    if (range) {
      const next = active[index + 1];
      const after = active[index + 2];
      if (
        next !== undefined &&
        after !== undefined &&
        trimWord(next.text).toLowerCase() === "of" &&
        /^\d{1,4}$/.test(trimWord(after.text))
      ) {
        const total = Number(trimWord(after.text));
        const start = Number(range[2]);
        const end = Number(range[3]);
        if (total === end - start + 1) return DECLINE;
      }

      const expanded = expandRange(Number(range[2]), Number(range[3]));
      if (expanded === null) {
        return refuse("descending-range", `episode range ${token.raw} descends or is too large`);
      }
      return multiMatch(input, token, Number(range[1]), expanded);
    }

    const sequence = /^S(\d{1,2})E(\d{1,3})((?:E\d{1,3})+)$/i.exec(text);
    if (sequence) {
      const episodes: number[] = [];
      for (const found of text.matchAll(/E(\d{1,3})/gi)) episodes.push(Number(found[1]));
      if (hasDescending(episodes)) {
        return refuse("descending-range", `episode list ${token.raw} is not ascending`);
      }
      return multiMatch(input, token, Number(sequence[1]), episodes);
    }

    const xSequence = /^(\d{1,2})x(\d{1,3})x(\d{1,3})$/i.exec(text);
    if (xSequence) {
      const episodes = [Number(xSequence[2]), Number(xSequence[3])];
      if (hasDescending(episodes)) {
        return refuse("descending-range", `episode list ${token.raw} is not ascending`);
      }
      return multiMatch(input, token, Number(xSequence[1]), episodes);
    }

    // Separated repeats: "S01E01 E02", "S01E01 - E03", "S01E01-S01E03".
    const head = /^S(\d{1,2})E(\d{1,3})$/i.exec(text);
    if (head) {
      const season = Number(head[1]);
      const episodes: number[] = [Number(head[2])];
      const markers: Token[] = [token];
      let probe = index + 1;

      while (probe < active.length) {
        const separator = active[probe];
        const hadSeparator = separator !== undefined && isSeparatorText(separator.text);
        const at = hadSeparator ? probe + 1 : probe;
        const next = active[at];
        if (next === undefined) break;
        const nextText = trimWord(next.text);

        const nextEpisode = /^E(?:P)?(\d{1,3})$/i.exec(nextText);
        if (nextEpisode !== null) {
          if (hadSeparator) {
            const previousEpisode = episodes[episodes.length - 1];
            if (previousEpisode === undefined) break;
            const expanded = expandRange(previousEpisode, Number(nextEpisode[1]));
            if (expanded === null) {
              return refuse("descending-range", `episode range after ${token.raw} descends`);
            }
            episodes.pop();
            episodes.push(...expanded);
            markers.push(next);
            probe = at + 1;
            break;
          }
          episodes.push(Number(nextEpisode[1]));
          markers.push(next);
          probe = at + 1;
          continue;
        }

        const nextJoined = /^S(\d{1,2})E(?:P)?(\d{1,3})$/i.exec(nextText);
        if (nextJoined !== null && Number(nextJoined[1]) === season) {
          if (hadSeparator) {
            const previousEpisode = episodes[episodes.length - 1];
            if (previousEpisode === undefined) break;
            const expanded = expandRange(previousEpisode, Number(nextJoined[2]));
            if (expanded === null) {
              return refuse("descending-range", `episode range after ${token.raw} descends`);
            }
            episodes.pop();
            episodes.push(...expanded);
            markers.push(next);
            probe = at + 1;
            break;
          }
          episodes.push(Number(nextJoined[2]));
          markers.push(next);
          probe = at + 1;
          continue;
        }

        if (hadSeparator && /^\d{1,3}$/.test(nextText)) {
          const previousEpisode = episodes[episodes.length - 1];
          if (previousEpisode === undefined) break;
          const expanded = expandRange(previousEpisode, Number(nextText));
          if (expanded === null) {
            return refuse("descending-range", `episode range after ${token.raw} descends`);
          }
          episodes.pop();
          episodes.push(...expanded);
          markers.push(next);
          probe = at + 1;
        }
        break;
      }

      if (markers.length > 1) {
        if (hasDescending(episodes)) {
          return refuse("descending-range", `episode list ${token.raw} is not ascending`);
        }
        const span = markerSpan(markers);
        if (span === undefined) return DECLINE;
        return matched({
          grammar: "multi-part",
          match: markers.map((entry) => entry.raw).join(" "),
          consumed: markers.map((entry) => entry.raw),
          assumptions: [],
          markerFrom: token.index,
          markerTo: span.to,
          seasons: [season],
          episodes,
          special: season === 0 || episodes.includes(0),
          split: false,
          miniSeries: false,
          seasonAssumed: false,
          ambiguous: [],
        });
      }
    }

    const splitWithSeason = /^S(\d{1,2})E(\d{1,3})([ab])$/i.exec(text);
    if (splitWithSeason) {
      return multiMatch(input, token, Number(splitWithSeason[1]), [
        Number(splitWithSeason[2]),
      ], { split: true });
    }

    const bareSplit = /^(\d{1,3})([ab])$/i.exec(text);
    if (bareSplit && hasTitleBefore(input.tokens, input.titleFrom, token.index)) {
      return matched({
        grammar: "multi-part",
        match: token.raw,
        consumed: [token.raw],
        assumptions: ["split part letter belongs to a single episode"],
        markerFrom: token.index,
        markerTo: token.index + 1,
        seasons: [1],
        episodes: [Number(bareSplit[1])],
        special: false,
        split: true,
        miniSeries: true,
        seasonAssumed: true,
        ambiguous: [],
      });
    }
  }

  return DECLINE;
}

const SEASON_WORD =
  /^(?:season|saison|sezon|stagione|temporada|säsong|sasong|seizoen|kausi|sæson|sesong|serie)$/i;
const EPISODE_WORD =
  /^(?:episode|ep|épisode|episodio|episódio|folge|aflevering|avsnitt)$/i;

function episodeSeasonMatch(
  _input: GrammarInput,
  markerTokens: readonly Token[],
  season: number,
  episode: number,
): GrammarOutcome {
  const tokens = [...markerTokens];
  const span = markerSpan(tokens);
  if (span === undefined) return DECLINE;
  return matched({
    grammar: "episode-season",
    match: tokens.map((token) => token.raw).join(" "),
    consumed: tokens.map((token) => token.raw),
    assumptions: [],
    markerFrom: span.from,
    markerTo: span.to,
    seasons: [season],
    episodes: [episode],
    special: season === 0 || episode === 0,
    split: false,
    miniSeries: false,
    seasonAssumed: false,
    ambiguous: [],
  });
}

export function matchEpisodeSeason(input: GrammarInput): GrammarOutcome {
  const { active } = input;

  for (let index = 0; index < active.length; index += 1) {
    const token = active[index];
    if (token === undefined) continue;
    const text = trimWord(token.text);

    const joined = /^S(\d{1,2})E(?:P)?(\d{1,3})$/i.exec(text);
    if (joined) {
      return episodeSeasonMatch(input, [token], Number(joined[1]), Number(joined[2]));
    }

    const dashed = /^S(\d{1,2})[-~]E(?:P)?(\d{1,3})$/i.exec(text);
    if (dashed) {
      return episodeSeasonMatch(input, [token], Number(dashed[1]), Number(dashed[2]));
    }

    const xForm = /^(\d{1,2})x(\d{1,3})$/i.exec(text);
    if (xForm) {
      return episodeSeasonMatch(input, [token], Number(xForm[1]), Number(xForm[2]));
    }

    // "Show.1.02": a zero-padded fractional part is a season/episode pair. A
    // one-digit fraction (12.5) stays an absolute special instead.
    const dotted = /^(\d{1,2})\.(\d{2,3})$/.exec(text);
    if (dotted) {
      return episodeSeasonMatch(input, [token], Number(dotted[1]), Number(dotted[2]));
    }

    const seasonOnly = /^S(\d{1,2})$/i.exec(text);
    const next = active[index + 1];
    if (seasonOnly && next !== undefined) {
      const episodeOnly = /^E(?:P)?(\d{1,3})$/i.exec(trimWord(next.text));
      if (episodeOnly) {
        return episodeSeasonMatch(input, [token, next], Number(seasonOnly[1]), Number(episodeOnly[1]));
      }
    }

    if (SEASON_WORD.test(text) && index + 3 < active.length) {
      const seasonNumber = active[index + 1];
      const episodeWord = active[index + 2];
      const episodeNumber = active[index + 3];
      if (
        seasonNumber !== undefined &&
        episodeWord !== undefined &&
        episodeNumber !== undefined &&
        /^\d{1,2}$/.test(trimWord(seasonNumber.text)) &&
        EPISODE_WORD.test(trimWord(episodeWord.text)) &&
        /^\d{1,3}$/.test(trimWord(episodeNumber.text))
      ) {
        return episodeSeasonMatch(
          input,
          [token, seasonNumber, episodeWord, episodeNumber],
          Number(trimWord(seasonNumber.text)),
          Number(trimWord(episodeNumber.text)),
        );
      }
    }
  }

  return DECLINE;
}

interface SeasonValue {
  readonly values: readonly number[];
}

function seasonValue(text: string): SeasonValue | undefined {
  const value = trimWord(text);

  const range = /^S(\d{1,2})((?:[-~]S?\d{1,3})+)$/i.exec(value);
  if (range) {
    const values: number[] = [Number(range[1])];
    const tail = range[2];
    if (tail !== undefined) {
      for (const found of tail.matchAll(/\d{1,3}/g)) values.push(Number(found[0]));
    }
    return { values };
  }

  const single = /^S(\d{1,2})$/i.exec(value);
  if (single) return { values: [Number(single[1])] };

  const wordRange = /^(?:season|saison|sezon|stagione|temporada|säsong|seizoen|kausi|sæson|sesong)\s*(\d{1,2})\s*[-~]\s*(\d{1,3})$/i.exec(
    value,
  );
  if (wordRange) return { values: [Number(wordRange[1]), Number(wordRange[2])] };

  const wordSingle =
    /^(?:season|saison|sezon|stagione|temporada|säsong|sasong|seizoen|kausi|sæson|sesong|serie)[ .]?(\d{1,2})$/i.exec(
      value,
    );
  if (wordSingle) return { values: [Number(wordSingle[1])] };

  return undefined;
}

interface SeasonCollection {
  readonly values: readonly number[];
  readonly tokens: readonly Token[];
  readonly nextIndex: number;
}

interface SeasonAt {
  readonly values: readonly number[];
  readonly tokens: readonly Token[];
  readonly nextIndex: number;
}

function seasonAt(active: readonly Token[], start: number): SeasonAt | undefined {
  const first = active[start];
  if (first === undefined) return undefined;

  const direct = seasonValue(first.text);
  if (direct !== undefined) {
    return { values: direct.values, tokens: [first], nextIndex: start + 1 };
  }

  const text = trimWord(first.text);
  if (!SEASON_WORD.test(text)) return undefined;

  const numberToken = active[start + 1];
  if (numberToken === undefined) return undefined;

  const numberText = trimWord(numberToken.text);
  const joinedRange = /^(\d{1,2})[-~](\d{1,3})$/.exec(numberText);
  if (joinedRange) {
    return {
      values: [Number(joinedRange[1]), Number(joinedRange[2])],
      tokens: [first, numberToken],
      nextIndex: start + 2,
    };
  }

  if (!/^\d{1,2}$/.test(numberText)) return undefined;

  const values: number[] = [Number(numberText)];
  const tokens: Token[] = [first, numberToken];
  let nextIndex = start + 2;

  const separator = active[nextIndex];
  const rangeEnd = active[nextIndex + 1];
  if (
    separator !== undefined &&
    isSeparatorText(separator.text) &&
    rangeEnd !== undefined &&
    /^\d{1,3}$/.test(trimWord(rangeEnd.text))
  ) {
    values.push(Number(trimWord(rangeEnd.text)));
    tokens.push(rangeEnd);
    nextIndex += 2;
  }

  return { values, tokens, nextIndex };
}

function collectSeasons(active: readonly Token[], start: number): SeasonCollection | undefined {
  const first = seasonAt(active, start);
  if (first === undefined) return undefined;

  const values = [...first.values];
  const tokens: Token[] = [...first.tokens];
  let index = first.nextIndex;

  while (index < active.length) {
    let probe = index;
    const separator = active[probe];
    if (separator !== undefined && isSeparatorText(separator.text)) probe += 1;
    const next = seasonAt(active, probe);
    if (next === undefined) break;
    values.push(...next.values);
    tokens.push(...next.tokens);
    index = next.nextIndex;
  }

  return { values, tokens, nextIndex: index };
}

function findPart(
  active: readonly Token[],
  from: number,
): { readonly part: number; readonly tokens: readonly Token[] } | undefined {
  for (let index = from; index < Math.min(active.length, from + 3); index += 1) {
    const token = active[index];
    if (token === undefined) continue;
    const joined = /^(?:part|vol|volume)[ .]?(\d{1,2})$/i.exec(trimWord(token.text));
    if (joined) return { part: Number(joined[1]), tokens: [token] };

    const word = trimWord(token.text);
    if (/^(?:part|vol|volume)$/i.test(word)) {
      const next = active[index + 1];
      if (next !== undefined && /^\d{1,2}$/.test(trimWord(next.text))) {
        return { part: Number(trimWord(next.text)), tokens: [token, next] };
      }
    }
  }
  return undefined;
}

export function matchSeasonPack(input: GrammarInput): GrammarOutcome {
  const { active } = input;

  for (let index = 0; index < active.length; index += 1) {
    const token = active[index];
    if (token === undefined) continue;
    const text = trimWord(token.text);

    const ofPack = /^S(\d{1,2})E(\d{1,3})[-~]E?(\d{1,3})$/i.exec(text);
    if (ofPack) {
      const ofWord = active[index + 1];
      const totalWord = active[index + 2];
      if (
        ofWord !== undefined &&
        totalWord !== undefined &&
        trimWord(ofWord.text).toLowerCase() === "of" &&
        /^\d{1,4}$/.test(trimWord(totalWord.text))
      ) {
        const start = Number(ofPack[2]);
        const end = Number(ofPack[3]);
        if (Number(trimWord(totalWord.text)) === end - start + 1) {
          const seasons = [Number(ofPack[1])];
          return matched({
            grammar: "season-pack",
            match: `${token.raw} ${ofWord.raw} ${totalWord.raw}`,
            consumed: [token.raw, ofWord.raw, totalWord.raw],
            assumptions: ["episode range plus total means a whole-season pack"],
            markerFrom: token.index,
            markerTo: totalWord.index + 1,
            seasons,
            episodes: [],
            special: seasons.includes(0),
            split: false,
            miniSeries: false,
            seasonAssumed: false,
            ambiguous: [],
          });
        }
      }
      continue;
    }

    const collection = collectSeasons(active, index);
    if (collection === undefined) continue;

    const collectionSpan = markerSpan(collection.tokens);
    if (collectionSpan === undefined) continue;

    const later = active.slice(collection.nextIndex);
    if (later.some((candidate) => /^E(?:P)?\d{1,3}$/i.test(trimWord(candidate.text)))) {
      return DECLINE;
    }
    if (later.some((candidate) => EPISODE_WORD.test(trimWord(candidate.text)))) {
      return DECLINE;
    }

    // "[Group] Show S01 12" states a season and an absolute number; the anime
    // grammar owns that shape, so do not swallow it as a season pack.
    const leading = detectLeadingGroup(input.tokens);
    if (
      leading !== undefined &&
      later.some((candidate) => /^\d{1,4}(?:\.\d{1,2})?$/.test(trimWord(candidate.text)))
    ) {
      return DECLINE;
    }

    if (hasDescending(collection.values)) {
      return refuse(
        "descending-range",
        `season list ${collection.tokens.map((entry) => entry.raw).join(" ")} descends`,
      );
    }

    let seasons = [...collection.values];
    const ambiguous: Ambiguity[] = [];
    let markerTo = collectionSpan.to;
    const consumed = collection.tokens.map((entry) => entry.raw);

    const firstSeason = seasons[0];
    const secondSeason = seasons[1];
    if (
      seasons.length === 2 &&
      firstSeason !== undefined &&
      secondSeason !== undefined &&
      secondSeason > firstSeason + 1
    ) {
      const start = firstSeason;
      const end = secondSeason;
      // A gap wider than `expandRange`'s ceiling is a refusal, not an assertion.
      // `S01-S999` is something a download name can say, and the non-null
      // assertion that used to be here turned it into a `TypeError` thrown out of
      // `parseReleaseName` — an unexplained failure in whatever job planned it,
      // where every other unusable name is a recorded outcome.
      const range = expandRange(start, end);
      if (range === null) {
        return refuse(
          "descending-range",
          `season range S${pad(start)}-S${pad(end)} is too large to expand`,
        );
      }
      seasons = [...range];
      ambiguous.push({
        field: "seasons",
        detail: "two listed seasons have a gap; the inclusive range is an assumption",
        readings: [
          `S${pad(start)}-S${pad(end)} inclusive (${seasons.map((value) => `S${pad(value)}`).join(", ")})`,
          `only the listed seasons S${pad(start)} and S${pad(end)}`,
        ],
      });
    }

    const part = findPart(active, collection.nextIndex);
    const partSpan = part === undefined ? undefined : markerSpan(part.tokens);
    if (part !== undefined && partSpan !== undefined) {
      markerTo = partSpan.to;
      consumed.push(...part.tokens.map((entry) => entry.raw));
    }

    return matched({
      grammar: "season-pack",
      match: consumed.join(" "),
      consumed,
      assumptions: [
        ...(ambiguous.length > 0
          ? ["two listed seasons with a gap expanded to the inclusive range"]
          : []),
        ...(part === undefined ? [] : ["part/volume marks a partial season"]),
      ],
      markerFrom: collectionSpan.from,
      markerTo,
      seasons,
      episodes: [],
      part: part?.part,
      special: seasons.includes(0),
      split: false,
      miniSeries: false,
      seasonAssumed: false,
      ambiguous,
    });
  }

  return DECLINE;
}

export function matchAnimeAbsolute(input: GrammarInput): GrammarOutcome {
  const group = detectLeadingGroup(input.tokens);
  if (group === undefined) return DECLINE;

  const decimals: Token[] = [];
  let absoluteToken: Token | undefined;
  let absolute: number | undefined;
  let absoluteRange: readonly [number, number] | undefined;

  for (const token of input.active) {
    if (token.index < input.titleFrom) continue;
    if (!hasTitleBefore(input.tokens, input.titleFrom, token.index)) continue;
    const text = trimWord(token.text);

    const decimal = /^(\d{1,4})\.(\d{1,2})$/.exec(text);
    if (decimal) {
      if (isYearLike(text)) continue;
      decimals.push(token);
      continue;
    }

    const range = /^(\d{1,4})[-~](\d{1,4})$/.exec(text);
    if (range) {
      if (absoluteToken !== undefined) continue;
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (end < start) {
        return refuse("descending-range", `absolute range ${token.raw} descends`);
      }
      absoluteRange = [start, end];
      absoluteToken = token;
      continue;
    }

    if (/^\d{1,4}$/.test(text)) {
      if (isYearLike(text)) continue;
      if (absoluteToken !== undefined) continue;
      absolute = Number(text);
      absoluteToken = token;
    }
  }

  if (decimals.length > 1) {
    return refuse(
      "invalid-absolute",
      `more than one decimal absolute (${decimals.map((token) => token.raw).join(", ")})`,
    );
  }

  if (decimals.length === 1) {
    if (absoluteToken !== undefined) return DECLINE;
    const decimalToken = decimals[0];
    if (decimalToken === undefined) return DECLINE;
    const value = Number(trimWord(decimalToken.text));
    absolute = value;
    absoluteToken = decimalToken;
  }

  if (absoluteToken === undefined) return DECLINE;

  const seasons: number[] = [];
  const episodes: number[] = [];
  const markers: Token[] = [absoluteToken];

  for (const token of input.active) {
    if (token.index < input.titleFrom) continue;
    if (token === absoluteToken) continue;
    const text = trimWord(token.text);
    const season = /^S(\d{1,2})$/i.exec(text);
    if (season) {
      seasons.push(Number(season[1]));
      markers.push(token);
      continue;
    }
    const episode = /^E(?:P)?(\d{1,3})$/i.exec(text);
    if (episode) {
      episodes.push(Number(episode[1]));
      markers.push(token);
    }
  }

  const markerFrom = Math.min(...markers.map((token) => token.index));
  const markerTo = Math.max(...markers.map((token) => token.index)) + 1;
  const isDecimal = trimWord(absoluteToken.text).includes(".");
  const special = isDecimal || seasons.includes(0) || episodes.includes(0);

  const groupToken = input.tokens.find(
    (token) =>
      token.bracket === "square" &&
      token.text.trim().replace(/\s+/g, " ") === group.name,
  );
  const markerTokens = markers
    .slice()
    .sort((left, right) => left.index - right.index)
    .map((token) => token.raw);

  return matched({
    grammar: "anime-absolute",
    match: markers
      .slice()
      .sort((left, right) => left.index - right.index)
      .map((token) => token.raw)
      .join(" "),
    consumed: [groupToken?.raw ?? group.name, ...markerTokens],
    assumptions: [
      "leading bracket treated as a fansub group",
      isDecimal ? "decimal absolute treated as a special" : "absolute episode numbering",
    ],
    markerFrom,
    markerTo,
    seasons,
    episodes,
    absolute,
    absoluteRange,
    special,
    split: false,
    miniSeries: false,
    seasonAssumed: false,
    ambiguous: [],
  });
}

export function matchGeneric(input: GrammarInput): GrammarOutcome {
  const { active } = input;

  for (const token of active) {
    if (token.index < input.titleFrom) continue;
    const text = trimWord(token.text);

    const episode = /^E(?:P)?(\d{1,3})$/i.exec(text);
    const wordEpisode = /^(?:episode|ep)[ .]?(\d{1,3})$/i.exec(text);
    const standalone = /^(\d{1,3})$/.exec(text);
    const value = episode?.[1] ?? wordEpisode?.[1] ?? standalone?.[1];
    if (value === undefined) continue;

    return matched({
      grammar: "generic",
      match: token.raw,
      consumed: [token.raw],
      assumptions: [
        "episode-only name assumed to be season 1 (mini-series shape)",
      ],
      markerFrom: token.index,
      markerTo: token.index + 1,
      seasons: [1],
      episodes: [Number(value)],
      special: Number(value) === 0,
      split: false,
      miniSeries: true,
      seasonAssumed: true,
      ambiguous: [],
    });
  }

  // Prefer the last year with a title before it: "1917.2019" is the film 1917
  // released in 2019, so the right-most year is the release year and the
  // earlier one belongs to the title.
  let yearToken: Token | undefined;
  for (const token of active) {
    if (token.index < input.titleFrom) continue;
    if (!isYearLike(token.text)) continue;
    if (!hasTitleBefore(input.tokens, input.titleFrom, token.index)) continue;
    yearToken = token;
  }

  if (yearToken !== undefined) {
    return matched({
      grammar: "generic",
      match: yearToken.raw,
      consumed: [yearToken.raw],
      assumptions: ["year treated as a film year, not an episode number"],
      markerFrom: yearToken.index,
      markerTo: yearToken.index + 1,
      seasons: [],
      episodes: [],
      year: Number(trimWord(yearToken.text)),
      special: false,
      split: false,
      miniSeries: false,
      seasonAssumed: false,
      ambiguous: [],
    });
  }

  const numericCandidate = active.some((token) => {
    if (token.index < input.titleFrom) return false;
    if (!hasTitleBefore(input.tokens, input.titleFrom, token.index)) return false;
    const text = trimWord(token.text);
    return (
      /^\d{1,4}$/.test(text) ||
      /^\d{1,4}\.\d{1,2}$/.test(text) ||
      /^\d{1,4}[-~]\d{1,4}$/.test(text)
    );
  });
  if (numericCandidate) return DECLINE;

  const hasTechnical = input.tokens.some((token) => isTechnicalToken(token));
  const group = detectGroup(input.tokens);
  if (!hasTechnical && group === undefined) return DECLINE;

  const boundary = input.tokens.findIndex(
    (token) =>
      isTechnicalToken(token) &&
      hasTitleBefore(input.tokens, input.titleFrom, token.index),
  );
  const markerFrom = boundary === -1 ? input.tokens.length : boundary;
  const title = cleanTitle(input.tokens, input.titleFrom, markerFrom);
  if (title.length === 0) return DECLINE;
  if (!hasWordTitle(input.tokens, input.titleFrom, markerFrom)) return DECLINE;

  return matched({
    grammar: "generic",
    match: "",
    consumed: [],
    assumptions: [
      "no identity marker found; parsed as a bare release with title and technical tail only",
    ],
    markerFrom,
    markerTo: markerFrom,
    seasons: [],
    episodes: [],
    special: false,
    split: false,
    miniSeries: false,
    seasonAssumed: false,
    ambiguous: [],
  });
}

export function matchAbsolute(input: GrammarInput): GrammarOutcome {
  const decimals: Token[] = [];
  let chosen: Token | undefined;
  let value: number | undefined;
  let range: readonly [number, number] | undefined;
  const readings: string[] = [];

  for (const token of input.active) {
    if (token.index < input.titleFrom) continue;
    if (!hasTitleBefore(input.tokens, input.titleFrom, token.index)) continue;
    const text = trimWord(token.text);

    const decimal = /^(\d{1,4})\.(\d{1,2})$/.exec(text);
    if (decimal) {
      decimals.push(token);
      if (chosen === undefined) {
        chosen = token;
        value = Number(text);
      }
      continue;
    }

    const rangeMatch = /^(\d{1,4})[-~](\d{1,4})$/.exec(text);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (end < start) {
        return refuse("descending-range", `absolute range ${token.raw} descends`);
      }
      if (chosen === undefined) {
        chosen = token;
        range = [start, end];
      }
      continue;
    }

    if (/^\d{1,4}$/.test(text) && !isYearLike(text)) {
      if (chosen === undefined) {
        chosen = token;
        value = Number(text);
      } else {
        readings.push(token.raw);
      }
    }
  }

  if (decimals.length > 1) {
    return refuse(
      "invalid-absolute",
      `more than one decimal absolute (${decimals.map((token) => token.raw).join(", ")})`,
    );
  }

  if (chosen === undefined) return DECLINE;

  const ambiguous: Ambiguity[] =
    readings.length === 0
      ? []
      : [
          {
            field: "absolute",
            detail: "more than one standalone number could be the absolute episode",
            readings: [chosen.raw, ...readings],
          },
        ];

  return matched({
    grammar: "absolute",
    match: chosen.raw,
    consumed: [chosen.raw],
    assumptions: [
      "last-resort absolute numbering; no season or date marker was available",
    ],
    markerFrom: chosen.index,
    markerTo: chosen.index + 1,
    seasons: [],
    episodes: [],
    absolute: value,
    absoluteRange: range,
    special: value !== undefined && !Number.isInteger(value),
    split: false,
    miniSeries: false,
    seasonAssumed: false,
    ambiguous,
  });
}
