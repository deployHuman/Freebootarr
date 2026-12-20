/**
 * Matching a client download to a wanted item for the outside-downloads scan.
 *
 * A wanted item has no torrent info hash until a search produced a candidate,
 * so the scan falls back to the same media-specific release-name matchers the
 * acquisition pass uses: movie title plus year, TV series plus season/episode,
 * music artist plus album. An exact info-hash match against a hash a decision
 * recorded is checked by the caller first and does not need this.
 */

import {
  movieReleaseMatches,
  movieReleaseYearOf,
  musicReleaseMatches,
  tvReleaseMatches,
} from "./acquire-match.js";
import { wantedAcquireQueryOf } from "./acquire-evaluate.js";
import { WANTED_STATE, type WantedItem } from "./types.js";

/** Wanted states an outside download may still satisfy. */
export const OUTSIDE_MATCH_WANTED_STATES = [WANTED_STATE.wanted, WANTED_STATE.found, WANTED_STATE.grabbed] as const;

export function isOutsideMatchWanted(item: Pick<WantedItem, "state">): boolean {
  return (OUTSIDE_MATCH_WANTED_STATES as readonly string[]).includes(item.state);
}

export function releaseNameMatchesWanted(wanted: WantedItem, releaseName: string): boolean {
  const query = wantedAcquireQueryOf(wanted);
  if (query === null) return false;
  switch (query.kind) {
    case "movie": {
      if (!movieReleaseMatches(query.query, releaseName)) return false;
      // Stricter than acquisition: a yearless release that merely contains the
      // title word is too weak to claim a downloaded copy on the card.
      return query.query.year === null || movieReleaseYearOf(releaseName) === query.query.year;
    }
    case "tv":
      return tvReleaseMatches(query.query, releaseName);
    case "music":
      return musicReleaseMatches(query.query, releaseName);
  }
}
