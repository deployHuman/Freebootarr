/**
 * The screen metadata service: the catalog's view of films and shows.
 *
 * The metadata port models identity, not a poster grid. `ProviderEntity` has a
 * name and a date; growing it with overviews, runtimes and image paths would
 * put UI fields on every provider, including the music ones that have no
 * business with them. This service keeps that boundary: it asks the TMDB
 * adapter for the raw document through the same shared client, serial throttle
 * and bounded payload cache the port uses, then maps a small screen-specific
 * shape beside it.
 *
 * Artwork is a path, never bytes. The provider returns a TMDB `poster_path`,
 * `backdrop_path` or `still_path`; the UI builds
 * `https://image.tmdb.org/t/p/{size}{path}` from its own bounded size list. No
 * image is fetched here, so the request budget stays with the provider.
 *
 * Parsing is defensive for the same reason as the adapter's: a half-filled
 * title would be stored as an undated, plotless fact. A missing optional field
 * is null (absence is a value); a payload of the wrong shape raises
 * `ProviderError("invalid-response")` and is never mapped into an empty object.
 * The API key never travels in a value or a message this module builds.
 */

import { isRecord } from "../json.js";
import { foldKey } from "../text/index.js";
import { parseProviderDate } from "./dates.js";
import type { TmdbExternalSource, TmdbProvider } from "./tmdb.js";
import { invalidResponse, requireRecordField } from "./types.js";

export type ScreenMediaKind = "movie" | "series";

export type ScreenArtworkKind = "poster" | "backdrop" | "logo" | "still";

export interface ScreenArtwork {
  readonly provider: "tmdb";
  readonly path: string;
  readonly kind: ScreenArtworkKind;
  readonly width: number | null;
  readonly height: number | null;
  readonly language: string | null;
}

export interface ScreenCastMember {
  readonly id: string | null;
  readonly name: string;
  readonly character: string | null;
  readonly order: number | null;
  readonly profilePath: string | null;
}

export interface ScreenTitleRating {
  readonly value: number;
  readonly votes: number;
}

export interface ScreenCollection {
  readonly id: string;
  readonly name: string;
  readonly overview: string | null;
}

/** The trimmed provider facts the metadata cache and NFO writer keep. */
export interface ScreenMetadataDetails {
  readonly originalTitle: string | null;
  readonly tagline: string | null;
  readonly releaseDate: string | null;
  readonly endDate: string | null;
  readonly status: string | null;
  readonly homepage: string | null;
  readonly certification: string | null;
  readonly runtimeMinutes: number | null;
  readonly rating: ScreenTitleRating | null;
  readonly genres: readonly string[];
  readonly countries: readonly string[];
  readonly studios: readonly string[];
  readonly keywords: readonly string[];
  readonly directors: readonly string[];
  readonly writers: readonly string[];
  readonly creators: readonly string[];
  readonly cast: readonly ScreenCastMember[];
  readonly collection: ScreenCollection | null;
  readonly seasons: readonly ScreenSeason[];
  readonly imdbId: string | null;
  readonly tvdbId: string | null;
}

export interface ScreenTitle {
  readonly provider: "tmdb";
  readonly id: string;
  readonly kind: ScreenMediaKind;
  readonly title: string;
  readonly originalTitle: string | null;
  readonly year: number | null;
  readonly releaseDate: string | null;
  readonly endDate: string | null;
  readonly overview: string | null;
  readonly tagline: string | null;
  readonly runtimeMinutes: number | null;
  readonly status: string | null;
  readonly homepage: string | null;
  readonly certification: string | null;
  readonly rating: ScreenTitleRating | null;
  readonly genres: readonly string[];
  readonly countries: readonly string[];
  readonly studios: readonly string[];
  readonly keywords: readonly string[];
  readonly directors: readonly string[];
  readonly writers: readonly string[];
  readonly creators: readonly string[];
  readonly cast: readonly ScreenCastMember[];
  readonly collection: ScreenCollection | null;
  readonly seasons: readonly ScreenSeason[];
  readonly externalIds: {
    readonly imdb: string | null;
    readonly tvdb: string | null;
  };
  readonly artwork: readonly ScreenArtwork[];
  readonly raw: unknown;
}

export interface ScreenSeason {
  readonly seriesId: string;
  readonly seasonNumber: number;
  readonly name: string | null;
  readonly overview: string | null;
  readonly airDate: string | null;
  readonly episodeCount: number | null;
  readonly poster: ScreenArtwork | null;
  /** Present when the season document (rather than a series summary) was read. */
  readonly episodes?: readonly ScreenEpisode[];
}

export interface ScreenEpisode {
  readonly seriesId: string;
  readonly seasonNumber: number;
  readonly episodeNumber: number;
  readonly id?: string | null;
  readonly title: string | null;
  readonly overview: string | null;
  readonly airDate: string | null;
  readonly runtimeMinutes: number | null;
  readonly still: ScreenArtwork | null;
}

export interface ScreenSearchCandidate {
  readonly provider: "tmdb";
  readonly id: string;
  readonly kind: ScreenMediaKind;
  readonly title: string;
  readonly originalTitle: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly poster: ScreenArtwork | null;
  readonly score: number | null;
}

export interface ScreenSearchQuery {
  readonly title: string;
  /** Omitted and null both mean "no year to compare"; the title alone decides. */
  readonly year?: number | null;
}

type JsonRecord = Record<string, unknown>;

function requireScreenKind(kind: unknown): ScreenMediaKind {
  if (kind === "movie" || kind === "series") return kind;
  throw new TypeError('kind must be "movie" or "series"');
}

function requireId(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${what} must be a non-empty id`);
  }
  return value.trim();
}

function requireYear(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new TypeError("year must be an integer when given");
  }
  return value;
}

function requiredString(record: JsonRecord, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidResponse(`${what}.${key} must be a non-empty string`);
  }
  return value;
}

function optionalString(record: JsonRecord, key: string, what: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidResponse(`${what}.${key} must be a string`);
  return value.trim() === "" ? null : value;
}

/** Provider ids are numbers in the document and strings everywhere here. */
function requiredId(record: JsonRecord, what: string): string {
  const value = record.id;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw invalidResponse(`${what}.id must be a positive integer`);
}

function requiredInteger(record: JsonRecord, key: string, what: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw invalidResponse(`${what}.${key} must be a non-negative integer`);
  }
  return value;
}

function optionalCount(value: unknown, key: string, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw invalidResponse(`${what}.${key} must be a non-negative integer`);
  }
  return value;
}

/** A runtime of zero is TMDB's "unknown", not a zero-minute film or episode. */
function positiveRuntime(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(`${field} must be a number`);
  }
  return value > 0 ? value : null;
}

function yearOf(value: unknown, field: string): number | null {
  const date = parseProviderDate(value, field);
  if (date.value === "") return null;
  return Number(date.value.slice(0, 4));
}

function artworkOf(
  record: JsonRecord,
  key: string,
  kind: ScreenArtworkKind,
  what: string,
): ScreenArtwork | null {
  const path = optionalString(record, key, what);
  if (path === null) return null;
  // TMDB does not return dimensions with these paths; null says "not known",
  // where a number would be a claim about the image file.
  return { provider: "tmdb", path, kind, width: null, height: null, language: null };
}

function imageArtworkOf(entry: unknown, kind: ScreenArtworkKind): ScreenArtwork | null {
  if (!isRecord(entry)) return null;
  const path = entry.file_path;
  if (typeof path !== "string" || path.trim() === "") return null;
  const width =
    typeof entry.width === "number" && Number.isInteger(entry.width) && entry.width > 0
      ? entry.width
      : null;
  const height =
    typeof entry.height === "number" && Number.isInteger(entry.height) && entry.height > 0
      ? entry.height
      : null;
  const language =
    typeof entry.iso_639_1 === "string" && entry.iso_639_1.trim() !== ""
      ? entry.iso_639_1.trim()
      : null;
  return { provider: "tmdb", path: path.trim(), kind, width, height, language };
}

function imageList(
  images: JsonRecord | null,
  key: string,
  kind: ScreenArtworkKind,
  what: string,
  limit: number,
): ScreenArtwork[] {
  if (images === null) return [];
  const value = images[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.images.${key} must be an array`);
  const entries: ScreenArtwork[] = [];
  for (const entry of value) {
    const mapped = imageArtworkOf(entry, kind);
    if (mapped !== null) entries.push(mapped);
    if (entries.length >= limit) break;
  }
  return entries;
}

function appendArtwork(
  target: ScreenArtwork[],
  seen: Set<string>,
  entries: readonly ScreenArtwork[],
): void {
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(entry);
  }
}

function namedList(value: unknown, key: string, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.${key} must be an array`);
  const names: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${what}.${key}[${index}] must be an object`);
    const name = entry.name;
    if (typeof name === "string" && name.trim() !== "") names.push(name.trim());
  }
  return [...new Set(names)];
}

function castOf(credits: JsonRecord | null, what: string): ScreenCastMember[] {
  if (credits === null) return [];
  const value = credits.cast;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.credits.cast must be an array`);
  const cast: ScreenCastMember[] = [];
  for (const [index, entry] of value.entries()) {
    const label = `${what}.credits.cast[${index}]`;
    const record = requireRecordField(entry, label);
    const name = requiredString(record, "name", label);
    const rawId = record.id;
    const id =
      typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0
        ? String(rawId)
        : typeof rawId === "string" && rawId.trim() !== ""
          ? rawId.trim()
          : null;
    cast.push({
      id,
      name,
      character: optionalString(record, "character", label),
      order:
        typeof record.order === "number" && Number.isInteger(record.order) && record.order >= 0
          ? record.order
          : null,
      profilePath: optionalString(record, "profile_path", label),
    });
  }
  return cast;
}

function creditsFromCrew(
  credits: JsonRecord | null,
  jobs: readonly string[],
  what: string,
): string[] {
  if (credits === null) return [];
  const value = credits.crew;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.credits.crew must be an array`);
  const wanted = new Set(jobs);
  const names: string[] = [];
  for (const [index, entry] of value.entries()) {
    const label = `${what}.credits.crew[${index}]`;
    const record = requireRecordField(entry, label);
    const job = optionalString(record, "job", label);
    if (job === null || !wanted.has(job)) continue;
    const name = optionalString(record, "name", label);
    if (name !== null && !names.includes(name)) names.push(name);
  }
  return names;
}

function keywordsOf(record: JsonRecord, kind: ScreenMediaKind, what: string): string[] {
  const block = record.keywords;
  if (block === undefined || block === null) return [];
  if (!isRecord(block)) throw invalidResponse(`${what}.keywords must be an object`);
  const list = kind === "movie" ? block.keywords : block.results;
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw invalidResponse(`${what}.keywords list must be an array`);
  const names: string[] = [];
  for (const [index, entry] of list.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${what}.keywords[${index}] must be an object`);
    const name = entry.name;
    if (typeof name === "string" && name.trim() !== "" && !names.includes(name.trim())) {
      names.push(name.trim());
    }
  }
  return names;
}

function certificationOf(kind: ScreenMediaKind, record: JsonRecord, what: string): string | null {
  if (kind === "movie") {
    const block = record.release_dates;
    if (block === undefined || block === null) return null;
    if (!isRecord(block)) throw invalidResponse(`${what}.release_dates must be an object`);
    const results = block.results;
    if (results === undefined || results === null) return null;
    if (!Array.isArray(results)) throw invalidResponse(`${what}.release_dates.results must be an array`);
    const countries = results.filter(isRecord);
    const ordered = [
      ...countries.filter((entry) => entry.iso_3166_1 === "US"),
      ...countries.filter((entry) => entry.iso_3166_1 !== "US"),
    ];
    for (const country of ordered) {
      const dates = country.release_dates;
      if (!Array.isArray(dates)) continue;
      for (const date of dates) {
        if (!isRecord(date)) continue;
        const certification = optionalString(date, "certification", `${what}.release_dates`);
        if (certification !== null) return certification;
      }
    }
    return null;
  }
  const block = record.content_ratings;
  if (block === undefined || block === null) return null;
  if (!isRecord(block)) throw invalidResponse(`${what}.content_ratings must be an object`);
  const results = block.results;
  if (results === undefined || results === null) return null;
  if (!Array.isArray(results)) throw invalidResponse(`${what}.content_ratings.results must be an array`);
  const countries = results.filter(isRecord);
  const ordered = [
    ...countries.filter((entry) => entry.iso_3166_1 === "US"),
    ...countries.filter((entry) => entry.iso_3166_1 !== "US"),
  ];
  for (const country of ordered) {
    const rating = optionalString(country, "rating", `${what}.content_ratings`);
    if (rating !== null) return rating;
  }
  return null;
}

function ratingOf(record: JsonRecord): ScreenTitleRating | null {
  const value = record.vote_average;
  const votes = record.vote_count;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 10) return null;
  if (typeof votes !== "number" || !Number.isInteger(votes) || votes <= 0) return null;
  return { value, votes };
}

function externalIdsOf(
  kind: ScreenMediaKind,
  record: JsonRecord,
  what: string,
): { imdb: string | null; tvdb: string | null } {
  const block = record.external_ids;
  if (block !== undefined && block !== null && !isRecord(block)) {
    throw invalidResponse(`${what}.external_ids must be an object`);
  }
  const external = isRecord(block) ? block : {};
  const rawImdb = external.imdb_id ?? (kind === "movie" ? record.imdb_id : undefined);
  const imdb =
    typeof rawImdb === "string" && /^tt\d{5,16}$/.test(rawImdb.trim()) ? rawImdb.trim() : null;
  const rawTvdb = external.tvdb_id;
  const tvdb =
    typeof rawTvdb === "number" && Number.isInteger(rawTvdb) && rawTvdb > 0
      ? String(rawTvdb)
      : typeof rawTvdb === "string" && /^[1-9]\d{0,17}$/.test(rawTvdb.trim())
        ? rawTvdb.trim()
        : null;
  return { imdb, tvdb };
}

function collectionOf(record: JsonRecord, what: string): ScreenCollection | null {
  const value = record.belongs_to_collection;
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw invalidResponse(`${what}.belongs_to_collection must be an object`);
  const id =
    typeof value.id === "number" && Number.isInteger(value.id) && value.id > 0
      ? String(value.id)
      : typeof value.id === "string" && value.id.trim() !== ""
        ? value.id.trim()
        : null;
  const name = optionalString(value, "name", `${what}.belongs_to_collection`);
  if (id === null || name === null) return null;
  return {
    id,
    name,
    overview: optionalString(value, "overview", `${what}.belongs_to_collection`),
  };
}

function dateOf(value: unknown, field: string): string | null {
  const parsed = parseProviderDate(value, field);
  return parsed.value === "" ? null : parsed.value;
}

function genreNames(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what}.genres must be an array`);
  const entries: unknown[] = value;
  return entries.map((entry, index) => {
    if (!isRecord(entry)) throw invalidResponse(`${what}.genres[${index}] must be an object`);
    const name = entry.name;
    if (typeof name !== "string" || name.trim() === "") {
      throw invalidResponse(`${what}.genres[${index}].name must be a non-empty string`);
    }
    return name.trim();
  });
}

/** A show's runtimes are a list; the first positive value is the episode length. */
function episodeRuntime(value: unknown, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw invalidResponse(`${what}.episode_run_time must be an array`);
  const entries: unknown[] = value;
  let runtime: number | null = null;
  for (const entry of entries) {
    if (typeof entry !== "number" || !Number.isFinite(entry)) {
      throw invalidResponse(`${what}.episode_run_time entries must be numbers`);
    }
    if (runtime === null && entry > 0) runtime = entry;
  }
  return runtime;
}

function titleFields(kind: ScreenMediaKind): {
  readonly title: string;
  readonly original: string;
  readonly date: string;
} {
  return kind === "movie"
    ? { title: "title", original: "original_title", date: "release_date" }
    : { title: "name", original: "original_name", date: "first_air_date" };
}

export function mapScreenTitle(kind: ScreenMediaKind, payload: unknown): ScreenTitle {
  const what = `${kind} payload`;
  const record = requireRecordField(payload, what);
  const fields = titleFields(kind);
  const id = requiredId(record, what);

  const imagesBlock = record.images;
  if (imagesBlock !== undefined && imagesBlock !== null && !isRecord(imagesBlock)) {
    throw invalidResponse(`${what}.images must be an object`);
  }
  const images = isRecord(imagesBlock) ? imagesBlock : null;
  const artwork: ScreenArtwork[] = [];
  const seenArtwork = new Set<string>();
  const poster = artworkOf(record, "poster_path", "poster", what);
  if (poster !== null) appendArtwork(artwork, seenArtwork, [poster]);
  appendArtwork(artwork, seenArtwork, imageList(images, "posters", "poster", what, 6));
  const backdrop = artworkOf(record, "backdrop_path", "backdrop", what);
  if (backdrop !== null) appendArtwork(artwork, seenArtwork, [backdrop]);
  appendArtwork(artwork, seenArtwork, imageList(images, "backdrops", "backdrop", what, 10));
  appendArtwork(artwork, seenArtwork, imageList(images, "logos", "logo", what, 8));

  const creditsBlock = record.credits;
  if (creditsBlock !== undefined && creditsBlock !== null && !isRecord(creditsBlock)) {
    throw invalidResponse(`${what}.credits must be an object`);
  }
  const credits = isRecord(creditsBlock) ? creditsBlock : null;
  const cast = castOf(credits, what);
  const directors = creditsFromCrew(credits, ["Director"], what);
  const writers = creditsFromCrew(
    credits,
    ["Screenplay", "Writer", "Teleplay", "Story"],
    what,
  );
  const creators =
    kind === "series" ? namedList(record.created_by, "created_by", what) : [];
  const countries = namedList(record.production_countries, "production_countries", what);
  const companies = namedList(record.production_companies, "production_companies", what);
  const networks = kind === "series" ? namedList(record.networks, "networks", what) : [];
  const studios = [...new Set([...networks, ...companies])];
  const externalIds = externalIdsOf(kind, record, what);
  const releaseDate = dateOf(record[fields.date], fields.date);
  const endDate =
    kind === "series" ? dateOf(record.last_air_date, `${what}.last_air_date`) : null;
  const rawSeasons = record.seasons;
  if (rawSeasons !== undefined && rawSeasons !== null && !Array.isArray(rawSeasons)) {
    throw invalidResponse(`${what}.seasons must be an array`);
  }
  const seasons = Array.isArray(rawSeasons)
    ? rawSeasons.map((entry) => mapScreenSeason(id, entry))
    : [];

  return {
    provider: "tmdb",
    id,
    kind,
    title: requiredString(record, fields.title, what),
    originalTitle: optionalString(record, fields.original, what),
    year: yearOf(record[fields.date], fields.date),
    releaseDate,
    endDate,
    overview: optionalString(record, "overview", what),
    tagline: optionalString(record, "tagline", what),
    runtimeMinutes:
      kind === "movie"
        ? positiveRuntime(record.runtime, `${what}.runtime`)
        : episodeRuntime(record.episode_run_time, what),
    status: optionalString(record, "status", what),
    homepage: optionalString(record, "homepage", what),
    certification: certificationOf(kind, record, what),
    rating: ratingOf(record),
    genres: genreNames(record.genres, what),
    countries,
    studios,
    keywords: keywordsOf(record, kind, what),
    directors,
    writers,
    creators,
    cast,
    collection: kind === "movie" ? collectionOf(record, what) : null,
    seasons,
    externalIds,
    artwork,
    raw: payload,
  };
}

/** Pick the fields the metadata cache stores from a mapped screen title. */
export function screenDetailsFromTitle(title: ScreenTitle): ScreenMetadataDetails {
  return {
    originalTitle: title.originalTitle,
    tagline: title.tagline,
    releaseDate: title.releaseDate,
    endDate: title.endDate,
    status: title.status,
    homepage: title.homepage,
    certification: title.certification,
    runtimeMinutes: title.runtimeMinutes,
    rating: title.rating,
    genres: title.genres,
    countries: title.countries,
    studios: title.studios,
    keywords: title.keywords,
    directors: title.directors,
    writers: title.writers,
    creators: title.creators,
    cast: title.cast,
    collection: title.collection,
    seasons: title.seasons,
    imdbId: title.externalIds.imdb,
    tvdbId: title.externalIds.tvdb,
  };
}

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

export function mapScreenSeason(seriesId: string, payload: unknown): ScreenSeason {
  const what = "season payload";
  const record = requireRecordField(payload, what);
  const seasonNumber = requiredInteger(record, "season_number", what);
  const rawEpisodes = record.episodes;
  if (rawEpisodes !== undefined && rawEpisodes !== null && !Array.isArray(rawEpisodes)) {
    throw invalidResponse(`${what}.episodes must be an array`);
  }
  const episodes = Array.isArray(rawEpisodes)
    ? rawEpisodes.map((entry) => mapEpisode(seriesId, seasonNumber, entry))
    : undefined;
  return {
    seriesId,
    seasonNumber,
    name: optionalString(record, "name", what),
    overview: optionalString(record, "overview", what),
    airDate: optionalString(record, "air_date", what),
    episodeCount: optionalCount(record.episode_count, "episode_count", what),
    poster: artworkOf(record, "poster_path", "poster", what),
    ...(episodes === undefined ? {} : { episodes }),
  };
}

function optionalProviderId(record: JsonRecord, key: string, what: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw invalidResponse(`${what}.${key} must be a positive integer`);
}

function mapEpisode(
  seriesId: string,
  seasonNumber: number,
  payload: unknown,
): ScreenEpisode {
  const what = "episode payload";
  const record = requireRecordField(payload, what);
  const id = optionalProviderId(record, "id", what);
  return {
    seriesId,
    seasonNumber,
    episodeNumber: requiredInteger(record, "episode_number", what),
    ...(id === null ? {} : { id }),
    title: optionalString(record, "name", what),
    overview: optionalString(record, "overview", what),
    airDate: optionalString(record, "air_date", what),
    runtimeMinutes: positiveRuntime(record.runtime, `${what}.runtime`),
    still: artworkOf(record, "still_path", "still", what),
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

export interface ScreenMetadataServiceOptions {
  readonly tmdb: TmdbProvider;
}

/**
 * The screen reads the catalog uses. One `TmdbProvider` is injected so the
 * serial throttle and payload cache are the process's, not one per call; a
 * service built per request would reset both and hammer the provider the
 * adapter's pacing exists to protect.
 */
/**
 * The season list already inside a series document. Exported for discovery,
 * which fetches the series once (with overview, genre and season list) instead
 * of asking for the same series a second time through the season route.
 */
export function mapScreenSeasonsFromPayload(
  seriesId: string,
  payload: unknown,
): ScreenSeason[] {
  const id = typeof seriesId === "string" ? seriesId.trim() : "";
  if (id === "") throw new TypeError("a series id is required");
  const record = requireRecordField(payload, "series payload");
  if (!Array.isArray(record.seasons)) {
    throw invalidResponse('series payload must contain a "seasons" array');
  }
  const seasons: unknown[] = record.seasons;
  return seasons.map((entry) => mapScreenSeason(id, entry));
}

const SCREEN_MOVIE_INCLUDES = [
  "credits",
  "external_ids",
  "images",
  "keywords",
  "release_dates",
] as const;

const SCREEN_SERIES_INCLUDES = [
  "credits",
  "external_ids",
  "images",
  "keywords",
  "content_ratings",
] as const;

export class ScreenMetadataService {
  private readonly tmdb: TmdbProvider;

  constructor(tmdb: TmdbProvider) {
    if (tmdb === null || typeof tmdb !== "object") {
      throw new TypeError("a ScreenMetadataService needs a TmdbProvider");
    }
    this.tmdb = tmdb;
  }

  /**
   * The provider's first page, ranked by `rankScreenCandidate`. The year is
   * applied here rather than as a TMDB filter so a near miss stays visible: a
   * regional release year and a query year can disagree without the title
   * being wrong.
   */
  async search(
    kind: ScreenMediaKind,
    title: string,
    year?: number | null,
  ): Promise<ScreenSearchCandidate[]> {
    const resolvedKind = requireScreenKind(kind);
    if (typeof title !== "string" || title.trim() === "") {
      throw new TypeError("title must be a non-empty string");
    }
    const wantedYear = year === undefined || year === null ? null : requireYear(year);
    const payload = await this.tmdb.screenSearch(resolvedKind, title.trim());
    const record = requireRecordField(payload, "search payload");
    if (!Array.isArray(record.results)) {
      throw invalidResponse('search payload must contain a "results" array');
    }

    const query: ScreenSearchQuery = { title: title.trim(), year: wantedYear };
    const results: unknown[] = record.results;
    return results
      .map((entry, index) => {
        const candidate = mapScreenCandidate(resolvedKind, entry, `search payload.results[${index}]`);
        return { ...candidate, score: rankScreenCandidate(query, candidate) };
      })
      .sort((left, right) => (right.score ?? 0) - (left.score ?? 0));
  }

  async movie(id: string): Promise<ScreenTitle> {
    const providerId = requireId(id, "a TMDB movie id");
    return mapScreenTitle(
      "movie",
      await this.tmdb.screenDetails("movie", providerId, SCREEN_MOVIE_INCLUDES),
    );
  }

  async series(id: string): Promise<ScreenTitle> {
    const providerId = requireId(id, "a TMDB series id");
    return mapScreenTitle(
      "series",
      await this.tmdb.screenDetails("series", providerId, SCREEN_SERIES_INCLUDES),
    );
  }

  /** The series document's season list; no per-season request is made. */
  async seasons(seriesId: string): Promise<ScreenSeason[]> {
    const id = requireId(seriesId, "seriesId");
    return [...(await this.series(id)).seasons];
  }

  async season(seriesId: string, seasonNumber: number): Promise<ScreenSeason> {
    const id = requireId(seriesId, "seriesId");
    return mapScreenSeason(id, await this.tmdb.screenSeason(id, seasonNumber));
  }

  async episode(
    seriesId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): Promise<ScreenEpisode> {
    const id = requireId(seriesId, "seriesId");
    const payload = await this.tmdb.screenEpisode(id, seasonNumber, episodeNumber);
    return mapEpisode(id, seasonNumber, payload);
  }

  /**
   * A film or show resolved from an IMDb or TVDB id through TMDB's `/find`.
   * Null is the provider saying neither list held the id; that is a fact, not
   * an outage. A film wins when both lists answer, so the result is stable.
   */
  async findByExternalId(
    source: TmdbExternalSource,
    id: string,
  ): Promise<ScreenTitle | null> {
    const externalId = requireId(id, "an external id");
    const payload = await this.tmdb.screenFind(source, externalId);
    const record = requireRecordField(payload, "find payload");

    const movies = resultArray(record, "movie_results");
    const firstMovie = movies[0];
    if (firstMovie !== undefined) return mapScreenTitle("movie", firstMovie);

    const shows = resultArray(record, "tv_results");
    const firstShow = shows[0];
    if (firstShow !== undefined) return mapScreenTitle("series", firstShow);

    return null;
  }
}

function resultArray(record: JsonRecord, key: string): unknown[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`find payload.${key} must be an array`);
  return value;
}

export function createScreenMetadataService(
  options: ScreenMetadataServiceOptions,
): ScreenMetadataService {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object carrying a TmdbProvider");
  }
  return new ScreenMetadataService(options.tmdb);
}
