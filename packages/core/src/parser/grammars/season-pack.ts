/**
 * The season-pack grammar: whole-season collections, season ranges, "of"
 * total packs and part/volume markers.
 */

import type { Ambiguity } from "../types.js";
import { detectLeadingGroup } from "../group.js";
import { trimWord, type Token } from "../tokens.js";
import { EPISODE_WORD, SEASON_WORD } from "./episode-season.js";
import {
  DECLINE,
  expandRange,
  hasDescending,
  isSeparatorText,
  markerSpan,
  matched,
  pad,
  refuse,
  type GrammarInput,
  type GrammarOutcome,
} from "./shared.js";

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
