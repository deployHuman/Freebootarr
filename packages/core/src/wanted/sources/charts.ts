/**
 * The chart feeds: Deezer genre album charts as candidate sources, and the
 * Apple Music and Deezer charts as a per-artist rank signal.
 *
 * A ranked chart is a dated ordering fact, unlike a play count: one spin of an
 * old hit is not a placing, but position 4 on a genre chart today is. Three
 * public feeds carry it without credentials — Apple Music's per-country
 * most-played RSS and Deezer's global and per-genre charts.
 *
 * The two uses fail differently, and that difference is the contract:
 * a candidate source throws so the run records the source as failed and keeps
 * the rest of the run honest, while a signal map is one input among many, so a
 * storefront that is down must not cost the ranks the other feeds produced.
 */

import { CONFIG } from "../../config/index.js";
import { DISCOVERY_DEFAULTS, DEEZER_GENRE_LABELS as CONFIG_GENRE_LABELS } from "../../config/discovery.js";
import { createHttpClient, HttpError, type HttpClient } from "../../http/index.js";
import type { MusicReleaseCandidate } from "../domains/music.js";
import type { CandidateSource } from "../types.js";
import { normaliseArtistName } from "./signals.js";
import { isRecord } from "../../json.js";

/** The genre ids the deployed configuration actually reads. */
export const DEFAULT_DEEZER_GENRES: readonly number[] = DISCOVERY_DEFAULTS.charts.deezerGenres;

/** Deezer genre id to the label a candidate carries as its genre. */
export const DEEZER_GENRE_LABELS: Readonly<Record<number, string>> = CONFIG_GENRE_LABELS;

export const DEFAULT_APPLE_COUNTRIES: readonly string[] = DISCOVERY_DEFAULTS.charts.appleCountries;

/** Entries requested from a chart when the caller does not say otherwise. */
export const DEFAULT_CHART_ENTRIES = DISCOVERY_DEFAULTS.charts.deezerEntries;

const DEEZER_API = "https://api.deezer.com";
const APPLE_RSS = "https://rss.marketingtools.apple.com";
const CHART_ORIGINS: readonly string[] = [DEEZER_API, APPLE_RSS];

/**
 * The only record types that describe a release we can look for: Deezer
 * answers `album` or `ep`, and an empty `record_type` is treated as an album
 * rather than dropped. Everything else — a single, a compilation — is a
 * different kind of thing and is skipped.
 */
const RELEASE_RECORD_TYPES: ReadonlySet<string> = new Set(["album", "ep"]);

export interface ChartsSourceOptions {
  /** Deezer genre ids whose album chart becomes one candidate source each. */
  readonly deezerGenres?: readonly number[];
  /** Entries requested from a Deezer chart, and the most the parse keeps. */
  readonly deezerEntries?: number;
  /** Apple Music storefronts read for a most-played rank. */
  readonly appleCountries?: readonly string[];
  /** Entries requested from an Apple most-played feed. */
  readonly appleEntries?: number;
  /** Whether the Deezer fields run at all; a caller may wire Apple alone. */
  readonly deezer?: boolean;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly userAgent?: string;
}

/**
 * The comparison form of an artist name on a chart. Chart feeds repeat an
 * artist in different case and spacing, and deduping those by eye is how the
 * same artist gets two ranks. This is the same canonical form the taste uses
 * for genre keys, so reuse it instead of writing a second one.
 */
export function normaliseChartArtist(name: unknown): string {
  return typeof name === "string" ? normaliseArtistName(name) : "";
}

function requireObject(payload: unknown, what: string): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new HttpError("invalid-response", `${what} is not a JSON object`);
  }
  return payload;
}

/** `payload.data` on a Deezer chart, or `invalid-response`. */
function deezerChartData(payload: unknown, what: string): readonly unknown[] {
  const body = requireObject(payload, what);
  if (!Array.isArray(body.data)) {
    throw new HttpError("invalid-response", `${what} has no data array`);
  }
  return body.data;
}

/** `feed.results` on an Apple Music RSS document, or `invalid-response`. */
function appleChartResults(payload: unknown, country: string): readonly unknown[] {
  const what = `apple music chart ${country}`;
  const feed = requireObject(payload, what).feed;
  if (!isRecord(feed)) {
    throw new HttpError("invalid-response", `${what} has no feed`);
  }
  if (!Array.isArray(feed.results)) {
    throw new HttpError("invalid-response", `${what} feed has no results array`);
  }
  return feed.results;
}

function nestedName(value: unknown): string {
  if (!isRecord(value) || typeof value.name !== "string") return "";
  return value.name;
}

function positiveCount(value: number | undefined, field: string): number {
  const count = value ?? DEFAULT_CHART_ENTRIES;
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`${field} must be a positive integer`);
  }
  return count;
}

function genreLabel(genre: number): string {
  return DEEZER_GENRE_LABELS[genre] ?? `genre ${genre}`;
}

function albumIdentifier(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  return "";
}

/**
 * A chart position as the 0..1 component the music policy scores.
 *
 * Same curve as the deployed generator, with the best possible rank as its
 * origin: first place is 1, every further place loses a tenth, and 11th or
 * worse is 0. The policy clamps too; this is the meaning of the number, not a
 * second bound.
 */
function chartScore(position: number): number {
  return Math.max(0, 1 - (position - 1) / 10);
}

function chartClient(options: ChartsSourceOptions): HttpClient {
  return createHttpClient({
    allowOrigins: CHART_ORIGINS,
    headers: { accept: "application/json" },
    timeoutMs: options.timeoutMs ?? CONFIG.http.timeoutMs.default,
    fetch: options.fetch,
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
  });
}

function deezerAlbumChartUrl(genre: number, entries: number): string {
  return `${DEEZER_API}/chart/${genre}/albums?limit=${entries}`;
}

function deezerTrackChartUrl(entries: number): string {
  return `${DEEZER_API}/chart/0/tracks?limit=${entries}`;
}

function appleMostPlayedUrl(country: string, entries: number): string {
  return `${APPLE_RSS}/api/v2/${encodeURIComponent(country)}/music/most-played/${entries}/songs.json`;
}

/**
 * Turn a Deezer genre album chart into release candidates.
 *
 * `chart` is the position read as the policy's 0..1 component, and a payload
 * that omits the position is treated as first place: a chart entry with no
 * number is still a chart entry, and scoring it at zero would quietly demote
 * it. The release id prefers the album id so a repeat run dedupes, and falls
 * back to artist and title for a payload that carries no id.
 *
 * No date here. The feed has none, and the source adds the run's day where it
 * has one; a parser that invented a date would make an offline fixture look
 * like a release fact.
 *
 * Exported so the mapping is tested offline against a recorded payload.
 */
export function parseDeezerAlbums(
  payload: unknown,
  genre: number,
  options: ChartsSourceOptions = {},
): MusicReleaseCandidate[] {
  const data = deezerChartData(payload, `deezer album chart ${genre}`);
  const bounded =
    options.deezerEntries === undefined
      ? data
      : data.slice(0, positiveCount(options.deezerEntries, "deezerEntries"));
  const label = genreLabel(genre);
  const candidates: MusicReleaseCandidate[] = [];

  for (const entry of bounded) {
    if (!isRecord(entry)) continue;

    const recordType = typeof entry.record_type === "string" ? entry.record_type.trim().toLowerCase() : "";
    if (recordType.length > 0 && !RELEASE_RECORD_TYPES.has(recordType)) continue;

    const artist = nestedName(entry.artist);
    const title = typeof entry.title === "string" ? entry.title : "";
    if (artist.trim().length === 0 || title.trim().length === 0) continue;

    const id = albumIdentifier(entry.id);
    const position =
      typeof entry.position === "number" && Number.isFinite(entry.position) ? entry.position : 0;

    candidates.push({
      releaseId: id.length > 0 ? `deezer:${id}` : `deezer:${artist}:${title}`,
      artist,
      title,
      genres: [label],
      chart: chartScore(position > 0 ? position : 1),
    });
  }

  return candidates;
}

/**
 * One candidate source per Deezer genre chart.
 *
 * The source asks for the configured number of entries and lets the engine
 * enforce its own per-source cap: truncating here would hide the overflow that
 * the run records as a deferral.
 *
 * A chart album is dated with the run's day. The feed carries no release date,
 * and the music domain promotes only a candidate that has one, so the day the
 * album was seen on the chart is the only date this source can support.
 */
export function createDeezerAlbumChartSource(
  genre: number,
  options: ChartsSourceOptions = {},
): CandidateSource<MusicReleaseCandidate> {
  if (!Number.isInteger(genre) || genre < 0) {
    throw new RangeError("genre must be a non-negative integer");
  }
  const entries = positiveCount(options.deezerEntries, "deezerEntries");
  const http = chartClient(options);
  const url = deezerAlbumChartUrl(genre, entries);

  return {
    id: `deezer-${genre}`,
    label: `Deezer album chart — ${genreLabel(genre)}`,
    async fetch(context) {
      const payload = await http.getJson(
        url,
        context.signal === undefined ? {} : { signal: context.signal },
      );
      const released = context.now.slice(0, 10);
      return parseDeezerAlbums(payload, genre, options).map((candidate) => ({
        ...candidate,
        released,
      }));
    },
  };
}

/** Every configured genre as its own source; none when Deezer is switched off. */
export function createDeezerAlbumChartSources(
  options: ChartsSourceOptions = {},
): readonly CandidateSource<MusicReleaseCandidate>[] {
  if ((options.deezer ?? true) === false) return [];
  return (options.deezerGenres ?? DEFAULT_DEEZER_GENRES).map((genre) =>
    createDeezerAlbumChartSource(genre, options),
  );
}

/**
 * Best (lowest) chart position per normalised artist name.
 *
 * This is a signal, not a candidate list: a track chart proves the artist is
 * being listened to, but the track is not the release we would look for. A
 * storefront or the global chart that fails is skipped without a word and
 * without discarding what the other feeds already produced, because one feed
 * being down is the normal state of a free endpoint.
 */
export async function fetchChartSignals(
  options: ChartsSourceOptions = {},
): Promise<ReadonlyMap<string, number>> {
  const best = new Map<string, number>();
  const http = chartClient(options);
  const appleEntries = positiveCount(options.appleEntries, "appleEntries");
  const deezerEntries = positiveCount(options.deezerEntries, "deezerEntries");

  const record = (artist: unknown, rank: number): void => {
    const key = normaliseChartArtist(artist);
    if (key.length === 0) return;
    const current = best.get(key);
    if (current === undefined || rank < current) best.set(key, rank);
  };

  for (const country of options.appleCountries ?? DEFAULT_APPLE_COUNTRIES) {
    if (country.trim().length === 0) continue;
    try {
      const payload = await http.getJson(appleMostPlayedUrl(country, appleEntries));
      appleChartResults(payload, country).forEach((item, index) => {
        if (isRecord(item)) record(item.artistName, index + 1);
      });
    } catch {
      // One country's feed is not the signal; the remaining feeds still are.
    }
  }

  if ((options.deezer ?? true) !== false) {
    try {
      const payload = await http.getJson(deezerTrackChartUrl(deezerEntries));
      deezerChartData(payload, "deezer track chart").forEach((item, index) => {
        if (isRecord(item)) record(nestedName(item.artist), index + 1);
      });
    } catch {
      // The global track chart is the last feed; a failure leaves the map as
      // the Apple countries built it.
    }
  }

  return best;
}
