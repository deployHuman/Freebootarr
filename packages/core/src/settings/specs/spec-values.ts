/** Values derived from the engine's ordinal quality ladders plus shared help text. */

import type { MediaType } from "../../domain.js";
import { MUSIC_QUALITY_LADDER } from "../../engine/media/music.js";
import { MOVIE_QUALITY_LADDER } from "../../engine/media/movie.js";
import { TV_QUALITY_LADDER } from "../../engine/media/tv.js";

/** Ordinal ladders come from the engine, so a profile value names a real rung. */
const stepsOf = (ladder: readonly { readonly id: string }[]): readonly string[] =>
  ladder.map((step) => step.id);

export const QUALITY_PROFILE_VALUES: Readonly<Record<MediaType, readonly string[]>> = {
  music: ["any", ...stepsOf(MUSIC_QUALITY_LADDER)],
  movie: ["any", ...stepsOf(MOVIE_QUALITY_LADDER)],
  tv: ["any", ...stepsOf(TV_QUALITY_LADDER)],
};

export const QUALITY_CUTOFF_VALUES: Readonly<Record<MediaType, readonly string[]>> = {
  music: ["none", ...stepsOf(MUSIC_QUALITY_LADDER)],
  movie: ["none", ...stepsOf(MOVIE_QUALITY_LADDER)],
  tv: ["none", ...stepsOf(TV_QUALITY_LADDER)],
};

export const NAMING_TOKENS_HELP =
  "Tokens: {albumartist}, {release}, {disc}, {track}, {title}, {year}, {quality}, {ext}, " +
  "{series}, {season}, {episode}, {absolute}. A [bracketed] optional part disappears when a " +
  "value it names is absent; a missing required value refuses that file rather than inventing " +
  "a name.";
