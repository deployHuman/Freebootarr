/**
 * The last-resort grammars: episode-only mini-series shapes, film years, bare
 * releases with only a technical tail, and absolute numbering without a season
 * or date marker.
 */

import type { Ambiguity } from "../types.js";
import { detectGroup } from "../group.js";
import { isTechnicalToken, isYearLike, trimWord, type Token } from "../tokens.js";
import {
  DECLINE,
  cleanTitle,
  hasTitleBefore,
  hasWordTitle,
  matched,
  refuse,
  type GrammarInput,
  type GrammarOutcome,
} from "./shared.js";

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
