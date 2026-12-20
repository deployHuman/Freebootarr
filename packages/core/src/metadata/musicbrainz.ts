/**
 * The direct MusicBrainz adapter.
 *
 * No Servarr proxy sits in front of this: a proxy is a single point that takes
 * every install down at once. The adapter owns translation, not transport: the
 * shared client bounds, locks and re-reads every exchange, while this file
 * keeps the provider's raw payload beside the flattened view, maps the
 * transport kinds into a closed provider vocabulary, and treats a 404 as a
 * recorded fact rather than an outage.
 *
 * Parsing is defensive by design: half-filled entities are worse than a
 * refusal, because a missing media list reads as "no discs" and is then stored
 * as truth. Any unexpected shape raises `invalid-response` for the whole call.
 */

import { ENTITY_PATH, MUSICBRAINZ_PROVIDER_ID } from "./musicbrainz/constants.js";
import type { MusicBrainzOptions } from "./musicbrainz/constants.js";
import {
  parseAliasPayload,
  parseEntity,
  parseSearchResults,
} from "./musicbrainz/parse.js";
import {
  buildSearchClauses,
  cacheKey,
  normaliseLimit,
  requireMusicKind,
  requireProviderId,
  resolveIncludes,
  searchCacheKey,
  searchTerm,
} from "./musicbrainz/query.js";
import { MusicBrainzTransport } from "./musicbrainz/transport.js";
import {
  ProviderError,
  isSubjectKind,
  type MetadataProvider,
  type ProviderAlias,
  type ProviderCandidate,
  type ProviderEntity,
  type ProviderSubject,
  type SearchQuery,
  type SubjectKind,
} from "./types.js";

export {
  DEFAULT_MUSICBRAINZ_BASE_URL,
  DEFAULT_MUSICBRAINZ_CACHE_MAX_BYTES,
  DEFAULT_MUSICBRAINZ_CACHE_MAX_ENTRIES,
  DEFAULT_MUSICBRAINZ_CACHE_TTL_MS,
  DEFAULT_MUSICBRAINZ_INCLUDES,
  DEFAULT_MUSICBRAINZ_SEARCH_CACHE_TTL_MS,
  MUSICBRAINZ_PROVIDER_ID,
  SUPPORTED_MUSICBRAINZ_INCLUDES,
} from "./musicbrainz/constants.js";
export type { MetadataFetchLike, MusicBrainzOptions } from "./musicbrainz/constants.js";

export class MusicBrainzProvider implements MetadataProvider {
  readonly id = MUSICBRAINZ_PROVIDER_ID;
  private readonly transport: MusicBrainzTransport;

  constructor(options: MusicBrainzOptions) {
    this.transport = new MusicBrainzTransport(options);
  }

  async lookup(
    subject: ProviderSubject,
    includes?: readonly string[],
  ): Promise<ProviderEntity> {
    if (subject === null || typeof subject !== "object") {
      throw new TypeError("subject must be an object");
    }
    if (subject.provider !== this.id) {
      throw new TypeError(
        `subject.provider must be "${this.id}" (got ${String(subject.provider)})`,
      );
    }
    if (!isSubjectKind(subject.kind)) {
      throw new TypeError("subject.kind is not a supported subject kind");
    }
    const kind = requireMusicKind(subject.kind);
    const providerId = requireProviderId(subject.providerId);
    const resolvedIncludes = resolveIncludes(kind, includes);
    const path = `${ENTITY_PATH[kind]}/${encodeURIComponent(providerId)}`;
    const key = cacheKey(path, resolvedIncludes);
    const params = new URLSearchParams();
    if (resolvedIncludes.length > 0) params.set("inc", resolvedIncludes.join("+"));

    const entry = await this.transport.cachedPayload(key, () =>
      this.transport.fetchJson(path, params),
    );
    try {
      return parseEntity(this.id, kind, entry.payload, entry.fetchedAtMs);
    } catch (error) {
      // A cached payload that cannot be parsed must not poison later calls.
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.transport.forget(key);
      }
      throw error;
    }
  }

  async search(subjectKind: SubjectKind, query: SearchQuery): Promise<readonly ProviderCandidate[]> {
    if (!isSubjectKind(subjectKind)) throw new TypeError("kind is not a supported subject kind");
    if (query === null || typeof query !== "object") {
      throw new TypeError("query must be an object");
    }
    const kind = requireMusicKind(subjectKind);
    const clauses = buildSearchClauses(kind, query);
    if (clauses.length === 0) {
      throw new TypeError("a MusicBrainz search needs at least one of artist, title or releaseGroup");
    }
    const searchQuery = clauses.join(" AND ");
    const limit = normaliseLimit(query.limit);

    const load = () => {
      const params = new URLSearchParams();
      params.set("query", searchQuery);
      params.set("limit", String(limit));
      return this.transport.fetchJson(ENTITY_PATH[kind], params);
    };
    // A ranking is reused for a shorter time than an entity, and never written
    // when the operator turned caching off.
    if (this.transport.searchCacheTtlMs === 0) {
      const payload = await load();
      return parseSearchResults(this.id, kind, payload, limit, searchTerm(query.artist, "artist"));
    }
    const key = searchCacheKey(kind, searchQuery, limit);
    const entry = await this.transport.cachedPayload(key, load, this.transport.searchCacheTtlMs);
    try {
      return parseSearchResults(
        this.id,
        kind,
        entry.payload,
        limit,
        searchTerm(query.artist, "artist"),
      );
    } catch (error) {
      // A cached payload that cannot be parsed must not poison later calls.
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.transport.forget(key);
      }
      throw error;
    }
  }

  async aliases(subjectKind: SubjectKind, providerId: string): Promise<readonly ProviderAlias[]> {
    if (!isSubjectKind(subjectKind)) throw new TypeError("kind is not a supported subject kind");
    const kind = requireMusicKind(subjectKind);
    const id = requireProviderId(providerId);
    // MusicBrainz exposes aliases for artists and works only; releases,
    // release groups and recordings have no alias sub-resource, so inventing
    // aliases from titles would corrupt identity.
    if (kind !== "artist" && kind !== "work") return [];

    const includes = ["aliases"] as const;
    const path = `${ENTITY_PATH[kind]}/${encodeURIComponent(id)}`;
    const key = cacheKey(path, includes);
    const params = new URLSearchParams();
    params.set("inc", includes.join("+"));
    const entry = await this.transport.cachedPayload(key, () =>
      this.transport.fetchJson(path, params),
    );
    try {
      return parseAliasPayload(entry.payload);
    } catch (error) {
      if (ProviderError.is(error) && error.kind === "invalid-response") {
        this.transport.forget(key);
      }
      throw error;
    }
  }
}
