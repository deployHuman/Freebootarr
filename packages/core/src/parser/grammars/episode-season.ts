/**
 * The episode/season grammar: explicit season-and-episode markers in joined,
 * dashed, x-form, dotted and worded shapes. The season and episode vocabulary
 * lists live here because the season-pack family reuses them.
 */

import { trimWord, type Token } from "../tokens.js";
import {
  DECLINE,
  markerSpan,
  matched,
  type GrammarInput,
  type GrammarOutcome,
} from "./shared.js";

export const SEASON_WORD =
  /^(?:season|saison|sezon|stagione|temporada|säsong|sasong|seizoen|kausi|sæson|sesong|serie)$/i;
export const EPISODE_WORD =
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
