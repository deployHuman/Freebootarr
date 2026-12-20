/**
 * Mapping for a TMDB film or series document: identity, credits, artwork and
 * the trimmed metadata-details projection. The payload readers live in
 * `payload.ts`; seasons map through `season.ts`.
 */

import { isRecord } from "../../json.js";
import { invalidResponse, requireRecordField } from "../types.js";
import {
  appendArtwork,
  artworkOf,
  dateOf,
  episodeRuntime,
  genreNames,
  imageList,
  namedList,
  optionalString,
  positiveRuntime,
  requiredId,
  requiredString,
  titleFields,
  yearOf,
  type JsonRecord,
} from "./payload.js";
import { mapScreenSeason } from "./season.js";
import type {
  ScreenArtwork,
  ScreenCastMember,
  ScreenCollection,
  ScreenMediaKind,
  ScreenMetadataDetails,
  ScreenTitle,
  ScreenTitleRating,
} from "./types.js";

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
