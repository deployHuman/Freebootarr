/**
 * TMDB list/search payloads into DiscoverCard values.
 *
 * The provider adapter validates its own transport and error vocabulary; this
 * mapper owns the stricter list shape. A malformed document is refused rather
 * than turned into an empty shelf, because "TMDB changed shape" and "nothing
 * matched" are different answers.
 */

import { isRecord } from "../json.js";
import { invalidResponse, requireRecordField } from "../metadata/types.js";
import { parseProviderDate } from "../metadata/dates.js";
import { isImdbTitleId } from "../metadata/omdb.js";
import type { ScreenTitle } from "../metadata/screen.js";
import { screenDetailsFromTitle, screenTitleFacts } from "../metadata/screen.js";
import { catalogKeyOf } from "../library/catalog.js";
import { DISCOVER_CARD_STATE } from "./types.js";
import type {
  DiscoverCard,
  DiscoverGenre,
  DiscoverSubjectKind,
  ScreenDiscoverMedia,
} from "./types.js";

type JsonRecord = Record<string, unknown>;

function requiredString(record: JsonRecord, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidResponse(`${what}.${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(record: JsonRecord, key: string, what: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidResponse(`${what}.${key} must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function requiredId(record: JsonRecord, what: string): string {
  const value = record.id;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[1-9]\d{0,17}$/.test(value.trim())) return value.trim();
  throw invalidResponse(`${what}.id must be a positive integer`);
}

function optionalNumber(record: JsonRecord, key: string, what: string): number | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(`${what}.${key} must be a finite number`);
  }
  return value;
}

function integerArray(value: unknown, what: string): number[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidResponse(`${what} must be an array`);
  return value.map((entry, index) => {
    if (typeof entry !== "number" || !Number.isInteger(entry)) {
      throw invalidResponse(`${what}[${index}] must be an integer`);
    }
    return entry;
  });
}

function objectGenres(value: unknown, what: string): { ids: number[]; names: string[] } {
  if (value === undefined || value === null) return { ids: [], names: [] };
  if (!Array.isArray(value)) throw invalidResponse(`${what} must be an array`);
  const ids: number[] = [];
  const names: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${what}[${index}] must be an object`);
    const id = entry.id;
    const name = entry.name;
    if (typeof id === "number" && Number.isInteger(id)) ids.push(id);
    if (typeof name === "string" && name.trim() !== "") names.push(name.trim());
  }
  return { ids, names };
}

function fieldsOf(media: ScreenDiscoverMedia): {
  readonly title: string;
  readonly original: string;
  readonly date: string;
} {
  return media === "movie"
    ? { title: "title", original: "original_title", date: "release_date" }
    : { title: "name", original: "original_name", date: "first_air_date" };
}

export function discoverSubjectKind(media: ScreenDiscoverMedia): DiscoverSubjectKind {
  return media === "movie" ? "movie" : "series";
}

export function mapDiscoverCard(
  media: ScreenDiscoverMedia,
  entry: unknown,
  what: string,
  genreNamesById?: ReadonlyMap<number, string>,
): DiscoverCard | null {
  const record = requireRecordField(entry, what);
  if (record.adult === true) return null;
  const fields = fieldsOf(media);
  const providerId = requiredId(record, what);
  const title = requiredString(record, fields.title, what);
  const originalTitle = optionalString(record, fields.original, what);
  const parsedDate = parseProviderDate(record[fields.date], `${what}.${fields.date}`);
  const subjectKind = discoverSubjectKind(media);
  const subjectId = `tmdb:${providerId}`;
  const catalogKey = catalogKeyOf(media, subjectKind, subjectId);
  const objectGenre = objectGenres(record.genres, `${what}.genres`);
  const genreIds = integerArray(record.genre_ids, `${what}.genre_ids`);
  const allGenreIds = [...new Set([...genreIds, ...objectGenre.ids])];
  const genreNames = [
    ...new Set([
      ...objectGenre.names,
      ...allGenreIds
        .map((id) => genreNamesById?.get(id))
        .filter((name): name is string => typeof name === "string"),
    ]),
  ];
  const year =
    parsedDate.value.length >= 4 ? Number(parsedDate.value.slice(0, 4)) : null;
  return {
    id: catalogKey,
    mediaType: media,
    subjectKind,
    provider: "tmdb",
    providerId,
    subjectId,
    catalogKey,
    title,
    originalTitle,
    year: Number.isInteger(year) && year !== null ? year : null,
    date: parsedDate.value,
    overview: optionalString(record, "overview", what),
    posterPath: optionalString(record, "poster_path", what),
    backdropPath: optionalString(record, "backdrop_path", what),
    genreIds: allGenreIds,
    genres: genreNames,
    popularity: optionalNumber(record, "popularity", what),
    voteAverage: optionalNumber(record, "vote_average", what),
    voteCount: optionalNumber(record, "vote_count", what),
    originalLanguage: optionalString(record, "original_language", what),
    state: DISCOVER_CARD_STATE.new,
  };
}

export function mapDiscoverResults(
  media: ScreenDiscoverMedia,
  payload: unknown,
  what: string,
  genreNamesById?: ReadonlyMap<number, string>,
): DiscoverCard[] {
  const record = requireRecordField(payload, what);
  if (!Array.isArray(record.results)) {
    throw invalidResponse(`${what}.results must be an array`);
  }
  const cards: DiscoverCard[] = [];
  for (const [index, entry] of record.results.entries()) {
    const card = mapDiscoverCard(media, entry, `${what}.results[${index}]`, genreNamesById);
    if (card !== null) cards.push(card);
  }
  return cards;
}

export interface DiscoverPageMapping {
  readonly cards: DiscoverCard[];
  readonly page: number;
  readonly totalPages: number;
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** A paged list or search answer: the mapped cards and the pager facts around them. */
export function mapDiscoverPage(
  media: ScreenDiscoverMedia,
  payload: unknown,
  what: string,
  genreNamesById?: ReadonlyMap<number, string>,
): DiscoverPageMapping {
  const cards = mapDiscoverResults(media, payload, what, genreNamesById);
  const record = requireRecordField(payload, what);
  const page = positiveInteger(record.page, 1);
  const totalPages = Math.max(page, positiveInteger(record.total_pages, 1));
  return { cards, page, totalPages };
}

export function mapDiscoverGenres(payload: unknown, what = "genre payload"): DiscoverGenre[] {
  const record = requireRecordField(payload, what);
  if (!Array.isArray(record.genres)) throw invalidResponse(`${what}.genres must be an array`);
  const genres: DiscoverGenre[] = [];
  for (const [index, entry] of record.genres.entries()) {
    if (!isRecord(entry)) throw invalidResponse(`${what}.genres[${index}] must be an object`);
    const id = entry.id;
    const name = entry.name;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
      throw invalidResponse(`${what}.genres[${index}].id must be a positive integer`);
    }
    if (typeof name !== "string" || name.trim() === "") {
      throw invalidResponse(`${what}.genres[${index}].name must be a non-empty string`);
    }
    genres.push({ id, name: name.trim() });
  }
  return genres;
}

/** The detail document's genre IDs and names, if present. */
export function discoverGenresFromRaw(raw: unknown): { ids: number[]; names: string[] } {
  if (!isRecord(raw)) return { ids: [], names: [] };
  return objectGenres(raw.genres, "genres");
}

export function discoverTitleFacts(title: ScreenTitle) {
  const raw = requireRecordField(title.raw, "title details");
  const externalIds = isRecord(raw.external_ids) ? raw.external_ids : null;
  const imdbId = [externalIds?.imdb_id, raw.imdb_id].find(isImdbTitleId)
    ?? title.externalIds.imdb;
  const average = optionalNumber(raw, "vote_average", "title details");
  const count = optionalNumber(raw, "vote_count", "title details");
  const media: ScreenDiscoverMedia = title.kind === "movie" ? "movie" : "tv";
  const recommendationsRaw = raw.recommendations;
  const hasRecommendations = isRecord(recommendationsRaw) && Array.isArray(recommendationsRaw.results);
  const artwork = (kind: ScreenTitle["artwork"][number]["kind"]): string[] =>
    title.artwork.filter((entry) => entry.kind === kind).map((entry) => entry.path);
  const posters = artwork("poster");
  const backdrops = artwork("backdrop");
  const logos = artwork("logo");
  const facts = screenTitleFacts(screenDetailsFromTitle(title), title.id);
  return {
    ...facts,
    imdbId: imdbId ?? facts.imdbId,
    posterPath: posters[0] ?? null,
    backdropPath: backdrops[0] ?? null,
    logoPath: logos[0] ?? null,
    backdrops,
    logos,
    recommendations: hasRecommendations
      ? mapDiscoverResults(media, recommendationsRaw, "title details.recommendations")
      : [],
    tmdbRating: average !== null && average > 0 && average <= 10 && count !== null && count > 0 ? average : null,
  };
}
