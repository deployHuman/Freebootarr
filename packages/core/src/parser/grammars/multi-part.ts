/**
 * The multi-part grammar: episode ranges, lists, separated repeats and split
 * part letters within a single season.
 */

import { trimWord, type Token } from "../tokens.js";
import {
  DECLINE,
  expandRange,
  hasDescending,
  hasTitleBefore,
  isSeparatorText,
  markerSpan,
  matched,
  refuse,
  type GrammarInput,
  type GrammarOutcome,
} from "./shared.js";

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
