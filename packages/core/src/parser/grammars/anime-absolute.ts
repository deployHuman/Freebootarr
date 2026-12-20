/**
 * The anime-absolute grammar: a leading bracket names the fansub group and the
 * numeric markers are absolute episode numbering, not a season/episode pair.
 */

import { detectLeadingGroup } from "../group.js";
import { isYearLike, trimWord, type Token } from "../tokens.js";
import {
  DECLINE,
  hasTitleBefore,
  matched,
  refuse,
  type GrammarInput,
  type GrammarOutcome,
} from "./shared.js";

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
