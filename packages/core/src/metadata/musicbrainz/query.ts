/**
 * MusicBrainz query building, include resolution and input validation.
 *
 * Lucene clause construction and the include vocabulary live together here so
 * every caller asks the same questions and the provider refuses unsupported
 * kinds in one place.
 */

import { ProviderError, type SearchQuery, type SubjectKind } from "../types.js";
import {
  DEFAULT_MUSICBRAINZ_INCLUDES,
  ENTITY_PATH,
  MUSICBRAINZ_KINDS,
  SEARCH_TITLE_FIELD,
  SUPPORTED_MUSICBRAINZ_INCLUDES,
  type MusicBrainzKind,
} from "./constants.js";

export function cacheKey(path: string, includes: readonly string[]): string {
  return `${path}?inc=${[...includes].sort().join("+")}`;
}

export function searchCacheKey(kind: MusicBrainzKind, query: string, limit: number): string {
  return `search/${ENTITY_PATH[kind]}?query=${query}&limit=${limit}`;
}

export function resolveIncludes(kind: MusicBrainzKind, includes?: readonly string[]): readonly string[] {
  if (includes === undefined) return DEFAULT_MUSICBRAINZ_INCLUDES[kind];
  const supported = SUPPORTED_MUSICBRAINZ_INCLUDES[kind];
  return includes.map((include) => {
    if (typeof include !== "string" || include.trim() === "") {
      throw new TypeError("a MusicBrainz include must be a non-empty string");
    }
    if (!supported.has(include)) {
      throw new TypeError(
        `MusicBrainz ${kind} lookup does not support include "${include}" (supported: ${[
          ...supported,
        ].join(", ")})`,
      );
    }
    return include;
  });
}

export function requireProviderId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError("providerId must be a non-empty string");
  }
  return value;
}

export function searchTerm(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

const LUCENE_SPECIAL = /([+\-!(){}[\]^"~*?:\\/&|])/g;

function escapeLucene(value: string): string {
  return value.replace(LUCENE_SPECIAL, "\\$1");
}

export function buildSearchClauses(kind: MusicBrainzKind, query: SearchQuery): string[] {
  const clauses: string[] = [];

  // The entity's own title is the selective clause, so it leads; the artist
  // narrows it and the release group narrows it further.
  const title = searchTerm(query.title, "title");
  if (title !== undefined) {
    clauses.push(`${SEARCH_TITLE_FIELD[kind]}:"${escapeLucene(title)}"`);
  }

  const artist = searchTerm(query.artist, "artist");
  if (artist !== undefined) {
    // An artist search is a question about a name a person knows, and for a
    // non-Latin or romanised name that is often an alias. The artist index
    // exposes `alias` beside `artist`, so one clause asks both; the provider's
    // score still puts an exact name match first. Every other kind searches an
    // artist credit, where an alias clause would match the wrong index.
    clauses.push(
      kind === "artist"
        ? `(artist:"${escapeLucene(artist)}" OR alias:"${escapeLucene(artist)}")`
        : `artist:"${escapeLucene(artist)}"`,
    );
  }

  const releaseGroup = searchTerm(query.releaseGroup, "releaseGroup");
  if (releaseGroup !== undefined) {
    // Only the release-group index exposes a release-group title field. The
    // release and recording indexes expose an MBID (`rgid`), not a title, so
    // pretending the same clause works there would silently return nothing.
    if (kind !== "release-group") {
      throw new TypeError(
        `MusicBrainz does not index release-group titles on ${kind} searches; search release-groups instead`,
      );
    }
    clauses.push(`releasegroup:"${escapeLucene(releaseGroup)}"`);
  }

  return [...new Set(clauses)];
}

export function normaliseLimit(value: unknown): number {
  if (value === undefined) return 25;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new RangeError("limit must be an integer between 1 and 100");
  }
  return value;
}

/**
 * The kind guard that makes the refusal explicit. A provider asked for a kind
 * it does not hold says so; answering "nothing found" would be stored as a fact
 * about a film MusicBrainz never indexed.
 */
export function requireMusicKind(kind: SubjectKind): MusicBrainzKind {
  const found = MUSICBRAINZ_KINDS.find((candidate) => candidate === kind);
  if (found === undefined) {
    throw new ProviderError(
      "unsupported",
      `MusicBrainz does not serve ${kind} identities; screen subjects come from a provider like TMDB`,
    );
  }
  return found;
}
