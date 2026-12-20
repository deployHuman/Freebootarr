import { foldKey } from "../../text/index.js";
import { requireRecordField } from "../types.js";
import {
  artworkOf,
  optionalString,
  requiredId,
  requiredString,
  titleFields,
  yearOf,
} from "./payload.js";
import type {
  ScreenMediaKind,
  ScreenSearchCandidate,
  ScreenSearchQuery,
} from "./types.js";

export function mapScreenCandidate(
  kind: ScreenMediaKind,
  entry: unknown,
  what: string,
): ScreenSearchCandidate {
  const record = requireRecordField(entry, what);
  const fields = titleFields(kind);
  return {
    provider: "tmdb",
    id: requiredId(record, what),
    kind,
    title: requiredString(record, fields.title, what),
    originalTitle: optionalString(record, fields.original, what),
    year: yearOf(record[fields.date], fields.date),
    overview: optionalString(record, "overview", what),
    poster: artworkOf(record, "poster_path", "poster", what),
    score: null,
  };
}

/**
 * A title's confidence that it is the one the query meant, in `0..1`.
 *
 * Three bands, because a title match and a year answer different questions:
 *
 * - the normalised titles are equal — `1` with the same known year, `0.75`
 *   when both years are known and differ, `0.6` when either year is unknown
 *   (the title is right and the year cannot contradict it);
 * - one title contains the other — `0.5` with a matching year, else `0.3`; a
 *   containment match is not the same title, so a year cannot lift it above an
 *   exact title whose year is merely unknown;
 * - otherwise `0` and the provider's own order stands.
 *
 * The localized title and the provider's original title are both compared: a
 * search answered in another language (`Clarksons gård` for `Clarksons Farm`)
 * still names the same work through `originalTitle`. Apostrophes are dropped
 * before folding so possessives compare as the same title (`Clarkson's Farm`
 * and `Clarksons Farm`). Normalisation is otherwise the repository's `foldKey`:
 * case, punctuation, diacritics and spacing do not decide an identity. The
 * helper is pure, so a caller can rank a stored candidate list without a
 * provider.
 */
function comparisonKey(value: string): string {
  return foldKey(value.replace(/['\u2018\u2019`]/g, ""));
}

function rankFoldedTitle(
  wanted: string,
  found: string,
  wantedYear: number | null,
  candidateYear: number | null,
): number {
  if (wanted === "" || found === "") return 0;
  if (wanted === found) {
    if (wantedYear === null || candidateYear === null) return 0.6;
    return wantedYear === candidateYear ? 1 : 0.75;
  }
  if (found.includes(wanted) || wanted.includes(found)) {
    return wantedYear !== null && candidateYear === wantedYear ? 0.5 : 0.3;
  }
  return 0;
}

export function rankScreenCandidate(
  query: ScreenSearchQuery,
  candidate: ScreenSearchCandidate,
): number {
  const wanted = comparisonKey(query.title);
  if (wanted === "") return 0;
  const wantedYear = query.year ?? null;
  const names =
    candidate.originalTitle === null
      ? [candidate.title]
      : [candidate.title, candidate.originalTitle];
  let best = 0;
  for (const name of names) {
    best = Math.max(
      best,
      rankFoldedTitle(wanted, comparisonKey(name), wantedYear, candidate.year),
    );
  }
  return best;
}
