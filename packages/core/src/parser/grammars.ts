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
 *
 * This file is the stable barrel. The grammar families live in `grammars/`:
 * shared types and helpers, air-date, multi-part, episode/season, season-pack,
 * anime-absolute and generic/absolute. Each family imports the shared pieces
 * from their one home.
 */

export {
  cleanTitle,
  leadingBracketEnd,
  pad,
  type GrammarInput,
  type GrammarMatch,
  type GrammarOutcome,
} from "./grammars/shared.js";
export { matchAirDate } from "./grammars/air-date.js";
export { matchMultiPart } from "./grammars/multi-part.js";
export { matchEpisodeSeason } from "./grammars/episode-season.js";
export { matchSeasonPack } from "./grammars/season-pack.js";
export { matchAnimeAbsolute } from "./grammars/anime-absolute.js";
export { matchAbsolute, matchGeneric } from "./grammars/generic.js";
