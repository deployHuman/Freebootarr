import type { TmdbExternalSource, TmdbProvider } from "../tmdb.js";
import { invalidResponse, requireRecordField } from "../types.js";
import { mapScreenCandidate, rankScreenCandidate } from "./candidates.js";
import type { JsonRecord } from "./payload.js";
import { mapEpisode, mapScreenSeason } from "./season.js";
import { mapScreenTitle } from "./title.js";
import type {
  ScreenEpisode,
  ScreenMediaKind,
  ScreenMetadataServiceOptions,
  ScreenSearchCandidate,
  ScreenSearchQuery,
  ScreenSeason,
  ScreenTitle,
} from "./types.js";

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

/**
 * The screen reads the catalog uses. One `TmdbProvider` is injected so the
 * serial throttle and payload cache are the process's, not one per call; a
 * service built per request would reset both and hammer the provider the
 * adapter's pacing exists to protect.
 */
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
