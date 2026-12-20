/**
 * The Taste routes: "what I want", as an API the page and the CLI share.
 *
 * Genres are a view over the settings values `preferred_genres`, `extra_genres`,
 * `exclude_genres` and `genre_top_n`, and every genre write goes through
 * `writeSettings`, so attribution, validation and the audit trail are the ones
 * every other setting already has. The route exists because the raw settings
 * shape is wrong for the job: `preferred_genres` is one opaque map that must be
 * replaced whole, and a page that asks a person to type JSON to add a genre is
 * a page that loses the reason this project exists.
 *
 * Artist entries are rows in `taste_artists`: the MusicBrainz id is identity and
 * the name/disambiguation are display facts captured when the artist is saved.
 * A saved list therefore draws without a lookup. The lookup routes still
 * resolve names — a pasted id has none yet, and an entry saved before the table
 * existed is filled on its first resolve — and report an unavailable provider
 * instead of inventing one, so the picker can fall back to a pasted id.
 *
 * The response shapes are the CLI contract. Adding a field is additive; renaming
 * one is a breaking change and needs a journal note.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  GENRE_CATALOGUE,
  ProviderError,
  TASTE_CANDIDATE_STATUSES,
  TasteCandidateError,
  acceptTasteCandidate,
  artworkSourceOf,
  artworkUrl,
  catalogKeyOf,
  countTasteCandidatesByStatus,
  effectiveSettings,
  isTasteArtistRole,
  isTasteCandidateStatus,
  listTasteArtists,
  listTasteCandidateInbox,
  mergeGenreMap,
  normaliseMbid,
  parseProviderUrl,
  rejectTasteCandidate,
  rememberTasteArtistFacts,
  removeTasteArtist,
  saveTasteArtist,
  selectSubjectMetadataByKeys,
  tasteView,
  writeSettings,
  type ArtistImage,
  type ArtistEntity,
  type MetadataProvider,
  type ProviderCandidate,
  type ProviderLifeSpan,
  type SettingUpdate,
  type TasteArtistView,
} from "@freebootarr/core";
import {
  HttpError,
  isRecord,
  listPageBounds,
  mediaTypeParam,
  objectBody,
  pageInfo,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { actorOf } from "./auth.js";
import { callProvider } from "./provider-http.js";
import { artistArtLookup, metadataProviderSource, type UnavailableProvider } from "./metadata-deps.js";

const DEFAULT_PROVIDER = "musicbrainz";
const LOOKUP_LIMIT = 25;
/** A name shorter than this is too broad to be a useful artist search. */
const ARTIST_QUERY_MIN = 3;

/** What the portrait route needs; a fake in a test is one object. */
export interface ArtistArtSource {
  readonly id: string;
  images(query: string): Promise<readonly ArtistImage[]>;
}

export interface TasteDeps {
  /** Configured metadata providers; defaults to the process resolver. */
  readonly providers?: ReadonlyMap<string, MetadataProvider>;
  readonly unavailable?: readonly UnavailableProvider[];
  /** Attribution for a write, never a request field. */
  readonly actor?: string;
  /** Best-effort artist portraits; defaults to the process-wide lookup. */
  readonly artistArt?: ArtistArtSource;
}

/** The default wiring: the same process-wide provider the metadata routes use. */
export function defaultTasteDeps(): TasteDeps {
  return metadataProviderSource();
}

/** The one read model. Every write route answers with it, so no page re-derives. */
function tastePayload(): Record<string, unknown> {
  const settings = effectiveSettings();
  return {
    ...tasteView(settings, listTasteArtists()),
    lookbackDays: settings.lookback_days,
    catalogue: GENRE_CATALOGUE,
  };
}

function write(updates: SettingUpdate[], deps: TasteDeps): string[] {
  const result = writeSettings(updates, actorOf(deps));
  if (!result.ok) {
    throw new HttpError(400, "taste was refused; nothing was written", result.errors);
  }
  return result.changed;
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, `${field} must be an array of strings`);
  return value.map((entry, index) => {
    if (typeof entry !== "string") {
      throw new HttpError(400, `${field}[${index}] must be a string`);
    }
    return entry;
  });
}

function numberField(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HttpError(400, `${field} must be a number`);
  }
  return value;
}

function additionsFrom(value: unknown): Record<string, number> {
  if (!isRecord(value)) throw new HttpError(400, "additions must be an object of genre to weight");
  const additions: Record<string, number> = {};
  for (const [genre, weight] of Object.entries(value)) {
    if (typeof weight !== "number" || !Number.isFinite(weight)) {
      throw new HttpError(400, `additions.${genre} must be a number`);
    }
    additions[genre] = weight;
  }
  return additions;
}

function providerFor(deps: TasteDeps, id: string): MetadataProvider {
  const provider = deps.providers?.get(id);
  if (provider === undefined) {
    const missing = deps.unavailable?.find((entry) => entry.providerId === id);
    throw new HttpError(
      503,
      `metadata provider ${id} is not available: ${missing?.reason ?? "no provider is configured for it"}`,
    );
  }
  return provider;
}

/** The artist's MusicBrainz page, the one place a person can see the whole record. */
function profileUrlFor(provider: string, mbid: string): string | null {
  return provider === DEFAULT_PROVIDER
    ? `https://musicbrainz.org/artist/${encodeURIComponent(mbid)}`
    : null;
}

function candidateView(provider: string, candidate: ProviderCandidate) {
  return {
    mbid: candidate.providerId,
    name: candidate.name,
    sortName: candidate.sortName,
    disambiguation: candidate.disambiguation,
    type: candidate.primaryType,
    score: candidate.score,
    confidence: candidate.confidence,
    provider,
    matchedAlias: candidate.matchedAlias,
    country: candidate.country,
    area: candidate.area,
    beginArea: candidate.beginArea,
    lifeSpan: candidate.lifeSpan,
    gender: candidate.gender,
    tags: candidate.tags,
    profileUrl: profileUrlFor(provider, candidate.providerId),
  };
}

function artistView(provider: string, artist: ArtistEntity) {
  return {
    mbid: artist.id,
    name: artist.name,
    sortName: artist.sortName,
    disambiguation: artist.disambiguation,
    type: artist.type,
    country: artist.country,
    area: artist.area,
    beginArea: artist.beginArea,
    gender: artist.gender,
    lifeSpan: artist.lifeSpan,
    tags: artist.tags,
    genres: artist.genres ?? [],
    imageUrl: artist.imageUrl ?? null,
    provider,
    profileUrl: profileUrlFor(provider, artist.id),
  };
}

async function searchArtists(
  deps: TasteDeps,
  providerId: string,
  query: string,
): Promise<Record<string, unknown>> {
  const provider = providerFor(deps, providerId);
  // A search is the one call here with no per-entry fallback, so an outage must
  // arrive as the provider's own 503 reason: a picker that said "internal
  // error" hid a one-line explanation behind a bug that did not exist.
  const candidates = await callProvider(() =>
    provider.search("artist", {
      title: query,
      limit: LOOKUP_LIMIT,
    }),
  );
  return {
    provider: providerId,
    artists: candidates.map((candidate) => candidateView(providerId, candidate)),
  };
}

/**
 * An artist id from either a bare MBID or the MusicBrainz URL a person copied.
 *
 * A release URL is not an artist id, so it answers "" like any malformed value:
 * the caller refuses with the same message, and nothing is stored by guessing
 * which entity the link was meant to name.
 */
function artistIdOf(value: unknown): string {
  if (typeof value === "string") {
    const parsed = parseProviderUrl(value);
    if (parsed !== null) return parsed.kind === "artist" ? parsed.providerId : "";
  }
  return normaliseMbid(value);
}

interface ResolvedArtistView {
  mbid: string;
  name: string | null;
  sortName?: string | null;
  disambiguation?: string | null;
  type?: string | null;
  country?: string | null;
  area?: string | null;
  beginArea?: string | null;
  gender?: string | null;
  lifeSpan?: ProviderLifeSpan | null;
  tags?: readonly string[];
  provider?: string;
  profileUrl?: string | null;
  missing?: boolean;
  error?: string;
}

async function resolveArtists(
  deps: TasteDeps,
  providerId: string,
  ids: readonly string[],
): Promise<{ provider: string; artists: ResolvedArtistView[] }> {
  const provider = providerFor(deps, providerId);
  const artists: ResolvedArtistView[] = [];

  for (const raw of ids) {
    const mbid = artistIdOf(raw);
    if (mbid === "") {
      artists.push({ mbid: raw, name: null, error: "not a MusicBrainz id" });
      continue;
    }
    try {
      const entity = await provider.lookup({ provider: providerId, providerId: mbid, kind: "artist" });
      if (entity.kind !== "artist") {
        artists.push({
          mbid,
          name: null,
          error: `the provider answered a ${entity.kind} for an artist id`,
          provider: providerId,
        });
        continue;
      }
      artists.push(artistView(providerId, entity));
    } catch (error) {
      // "Missing" is a recorded fact, and a provider outage is not. Both are
      // per-id so one bad id cannot blank the whole picker.
      artists.push({
        mbid,
        name: null,
        missing: ProviderError.is(error) && error.kind === "missing",
        error: error instanceof Error ? error.message : String(error),
        provider: providerId,
      });
    }
  }

  return { provider: providerId, artists };
}

function artistLists(): {
  seed_artists: TasteArtistView[];
  blocked_artists: TasteArtistView[];
} {
  const view = tasteView(effectiveSettings(), listTasteArtists());
  return { seed_artists: view.seedArtists, blocked_artists: view.blockedArtists };
}

export async function handleTaste(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: TasteDeps = defaultTasteDeps(),
): Promise<boolean> {
  if (path === "/api/taste") {
    if (method === "GET") {
      send(response, 200, tastePayload());
      return true;
    }

    if (method === "PATCH") {
      const body = objectBody(await readJson(request));

      const updates: SettingUpdate[] = [];
      if ("extraGenres" in body) {
        updates.push({ key: "extra_genres", value: stringList(body.extraGenres, "extraGenres") });
      }
      if ("excludeGenres" in body) {
        updates.push({
          key: "exclude_genres",
          value: stringList(body.excludeGenres, "excludeGenres"),
        });
      }
      if ("genreTopN" in body) {
        updates.push({ key: "genre_top_n", value: numberField(body.genreTopN, "genreTopN") });
      }
      if ("lookbackDays" in body) {
        updates.push({ key: "lookback_days", value: numberField(body.lookbackDays, "lookbackDays") });
      }
      if (updates.length === 0) {
        throw new HttpError(400, "nothing to update; send extraGenres, excludeGenres, genreTopN or lookbackDays");
      }

      send(response, 200, { changed: write(updates, deps), ...tastePayload() });
      return true;
    }

    requireMethod(request, response, ["GET", "PATCH"]);
    return true;
  }

  if (path === "/api/taste/genres") {
    if (method !== "PATCH") {
      requireMethod(request, response, ["PATCH"]);
      return true;
    }

    const body = objectBody(await readJson(request));

    let genres: Record<string, number>;
    if ("genres" in body) {
      if ("additions" in body || "removals" in body) {
        throw new HttpError(400, "send either a whole genres map or additions/removals, not both");
      }
      genres = additionsFrom(body.genres);
    } else {
      const merged = mergeGenreMap(
        effectiveSettings().preferred_genres,
        "additions" in body ? additionsFrom(body.additions) : {},
        "removals" in body ? stringList(body.removals, "removals") : [],
      );
      if (!merged.ok) {
        throw new HttpError(400, "taste was refused; nothing was written", merged.errors);
      }
      genres = merged.genres;
    }

    send(response, 200, {
      changed: write([{ key: "preferred_genres", value: genres }], deps),
      ...tastePayload(),
    });
    return true;
  }

  if (path === "/api/taste/inbox") {
    if (method !== "GET") {
      requireMethod(request, response, ["GET"]);
      return true;
    }
    const rawStatus = queryValue(url, "status");
    if (
      rawStatus !== undefined &&
      rawStatus !== "all" &&
      !isTasteCandidateStatus(rawStatus)
    ) {
      throw new HttpError(
        400,
        `status must be one of ${TASTE_CANDIDATE_STATUSES.join(", ")} or all`,
      );
    }
    const rawMediaType = mediaTypeParam(url);
    const rawOverlap = queryValue(url, "overlap");
    if (rawOverlap !== undefined && rawOverlap !== "true" && rawOverlap !== "false") {
      throw new HttpError(400, "overlap must be true or false");
    }
    const overlap = rawOverlap === "true";
    const status =
      rawStatus === undefined || rawStatus === "all" ? undefined : rawStatus;
    if (status !== undefined && overlap) {
      throw new HttpError(400, "send either status or overlap=true, not both");
    }
    const bounds = listPageBounds(url);
    const inbox = listTasteCandidateInbox(
      {
        ...(status === undefined ? {} : { status }),
        ...(rawMediaType === undefined ? {} : { mediaType: rawMediaType }),
        ...(overlap ? { overlap: true } : {}),
      },
      bounds.limit,
      bounds.offset,
    );
    const { total, ...payload } = inbox;
    const candidates = inbox.candidates.map((candidate) => ({
      ...candidate,
      catalogKey: candidate.mediaType === "music" ? null : catalogKeyOf(
        candidate.mediaType, candidate.subjectKind, `${candidate.provider}:${candidate.subjectId}`,
      ),
    }));
    const posters = new Map(selectSubjectMetadataByKeys(
      [...new Set(candidates.flatMap(({ catalogKey }) => catalogKey === null ? [] : [catalogKey]))],
    ).flatMap(({ catalogKey, poster }) => {
      const source = poster?.provider === "tmdb" ? artworkSourceOf(poster) : null;
      return source === null ? [] : [[catalogKey, artworkUrl(source)] as const];
    }));
    send(response, 200, {
      ...payload,
      candidates: candidates.map((candidate) => ({
        ...candidate, posterUrl: candidate.catalogKey === null ? null : posters.get(candidate.catalogKey) ?? null,
      })),
      page: pageInfo(bounds, total, inbox.candidates.length),
    });
    return true;
  }

  const candidatePath = /^\/api\/taste\/inbox\/(\d+)\/(accept|reject)$/.exec(path);
  if (candidatePath !== null) {
    if (method !== "POST") {
      requireMethod(request, response, ["POST"]);
      return true;
    }
    const id = Number(candidatePath[1]);
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new HttpError(400, "candidate id must be a positive integer");
    }
    try {
      const decision =
        candidatePath[2] === "accept"
          ? acceptTasteCandidate(id, actorOf(deps))
          : rejectTasteCandidate(id, actorOf(deps));
      if (decision === null) {
        throw new HttpError(404, `taste candidate ${id} does not exist`);
      }
      send(response, 200, {
        ...decision,
        counts: countTasteCandidatesByStatus(),
      });
    } catch (error) {
      if (error instanceof TasteCandidateError) {
        throw new HttpError(409, error.message, { code: error.code });
      }
      throw error;
    }
    return true;
  }

  if (path === "/api/taste/artists/images") {
    if (method !== "GET") {
      requireMethod(request, response, ["GET"]);
      return true;
    }
    const query = queryValue(url, "q");
    if (query === undefined || query.trim().length < ARTIST_QUERY_MIN) {
      throw new HttpError(400, `q must be at least ${ARTIST_QUERY_MIN} characters`);
    }
    const art = deps.artistArt ?? artistArtLookup();
    // Decoration only: an empty list is a complete answer, and a slow portrait
    // service never holds the search itself.
    send(response, 200, { provider: art.id, images: await art.images(query.trim()) });
    return true;
  }

  if (path === "/api/taste/artists") {
    if (method === "GET") {
      const providerId = queryValue(url, "provider") ?? DEFAULT_PROVIDER;
      const query = queryValue(url, "q");
      const rawIds = queryValue(url, "mbids");
      const rawId = queryValue(url, "mbid");

      if (rawId !== undefined) {
        if (query !== undefined || rawIds !== undefined) throw new HttpError(400, "send mbid on its own");
        const mbid = artistIdOf(rawId);
        if (mbid === "") throw new HttpError(400, "mbid must be a MusicBrainz artist id or artist URL");
        const provider = providerFor(deps, providerId);
        const entity = await callProvider(() =>
          provider.lookup({ provider: providerId, providerId: mbid, kind: "artist" }, ["genres", "tags", "url-rels"]),
        );
        if (entity.kind !== "artist") throw new HttpError(502, "metadata provider did not return an artist");
        send(response, 200, { artist: artistView(providerId, entity) });
        return true;
      }

      // A missing provider is an honest 200 with a reason here, not a 503: the
      // picker has a fallback (paste the id) and a failed lookup must not take
      // the whole Taste page with it.
      const unavailable = deps.unavailable?.find((entry) => entry.providerId === providerId);
      if (deps.providers?.get(providerId) === undefined) {
        send(response, 200, {
          provider: providerId,
          artists: [],
          unavailable: unavailable?.reason ?? "no provider is configured for it",
        });
        return true;
      }

      if (rawIds !== undefined) {
        const ids = rawIds
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
        if (ids.length === 0) throw new HttpError(400, "mbids is empty");
        const resolved = await resolveArtists(deps, providerId, ids.slice(0, LOOKUP_LIMIT));
        // A resolve is also how an entry stored before names existed gets one.
        // It fills display facts only: no row is added and no event is written.
        for (const artist of resolved.artists) {
          if (artist.name !== null && artist.name !== undefined) {
            rememberTasteArtistFacts(artist.mbid, artist.name, artist.disambiguation ?? null);
          }
        }
        send(response, 200, resolved);
        return true;
      }

      if (query === undefined || query.trim().length < ARTIST_QUERY_MIN) {
        throw new HttpError(400, `q must be at least ${ARTIST_QUERY_MIN} characters, or pass mbids=`);
      }
      send(response, 200, await searchArtists(deps, providerId, query.trim()));
      return true;
    }

    if (method === "POST") {
      const body = objectBody(await readJson(request));
      const role = body.role;
      if (!isTasteArtistRole(role)) throw new HttpError(400, 'role must be "seed" or "blocked"');
      const mbid = artistIdOf(body.mbid);
      if (mbid === "") {
        throw new HttpError(400, "mbid must be a MusicBrainz artist id or artist URL");
      }

      const suppliedName = typeof body.name === "string" ? body.name : null;
      let name = suppliedName;
      let disambiguation =
        typeof body.disambiguation === "string" ? body.disambiguation : null;

      // A pasted id is storable without a provider, but a provider that is
      // there should name it once so the saved list does not start as hex.
      const provider = deps.providers?.get(DEFAULT_PROVIDER);
      if (name === null && provider !== undefined) {
        try {
          const entity = await provider.lookup({
            provider: DEFAULT_PROVIDER,
            providerId: mbid,
            kind: "artist",
          });
          name = entity.name;
          disambiguation = disambiguation ?? entity.disambiguation;
        } catch {
          // The id is identity; a failed name lookup is not a failed save.
        }
      }

      const saved = saveTasteArtist(
        { role, mbid, name, disambiguation },
        actorOf(deps),
      );
      if (!saved.ok) {
        throw new HttpError(
          400,
          `${mbid} is already a ${saved.existing.role === "seed" ? "seed" : "blocked"} artist; remove it from that list first`,
        );
      }

      // Idempotent on purpose: a script that re-runs a seed list must not fail
      // on the second run. Repeated POSTs may still refresh display facts.
      send(response, saved.added ? 201 : 200, {
        added: saved.added,
        updated: saved.changed,
        artist: {
          role: saved.artist.role,
          mbid: saved.artist.mbid,
          name: saved.artist.name,
          disambiguation: saved.artist.disambiguation,
        },
        ...artistLists(),
      });
      return true;
    }

    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const artistPath = /^\/api\/taste\/artists\/(seed|blocked)\/([^/]+)$/.exec(path);
  if (artistPath !== null) {
    if (method !== "DELETE") {
      requireMethod(request, response, ["DELETE"]);
      return true;
    }
    const role = artistPath[1] ?? "";
    if (!isTasteArtistRole(role)) throw new HttpError(400, 'role must be "seed" or "blocked"');
    const mbid = artistIdOf(decodeURIComponent(artistPath[2] ?? ""));
    if (mbid === "") {
      throw new HttpError(400, "mbid must be a MusicBrainz artist id or artist URL");
    }

    if (!removeTasteArtist(role, mbid, actorOf(deps))) {
      send(response, 404, { error: { message: `${mbid} is not in the ${role} list` } });
      return true;
    }

    send(response, 200, { removed: true, ...artistLists() });
    return true;
  }

  return false;
}
