/**
 * Turning a Discover card into wanted intent.
 *
 * A film is one wanted item. A television show is a series policy plus one
 * wanted season pack per selected season: the wanted engine is episode-based,
 * so keeping season packs as the unit preserves the existing episode expander,
 * the compat surface and the catalog's series join.
 */

import {
  catalogKeyOf,
  type ArtworkRef,
  type SubjectMetadataRecord,
  type SubjectPolicyRecord,
} from "../library/catalog.js";
import { parseProviderDate } from "../metadata/dates.js";
import type { ScreenMetadataService, ScreenSeason, ScreenTitle } from "../metadata/screen.js";
import { isRecord } from "../json.js";
import { airedTvSeasons } from "../library/tv-tracking.js";
import { MOVIE_FEATURE_DOMAIN_ID } from "../wanted/domains/movie.js";
import { TV_EPISODE_DOMAIN_ID, tvIdentify } from "../wanted/domains/tv.js";
import { WANTED_REASON, WANTED_STATE, type WantedItemInput, type WantedQuality } from "../wanted/types.js";
import {
  DISCOVER_CARD_STATE,
  discoverAliasKey,
  type DiscoverCard,
  type TvWantMode,
  type TvWantPlan,
} from "./types.js";
import { discoverGenresFromRaw, discoverSubjectKind } from "./map.js";

function rawNumber(raw: unknown, key: string): number | null {
  if (!isRecord(raw)) return null;
  const value = raw[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rawString(raw: unknown, key: string): string | null {
  if (!isRecord(raw)) return null;
  const value = raw[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export function cardFromScreenTitle(title: ScreenTitle): DiscoverCard {
  const media = title.kind === "movie" ? "movie" : "tv";
  const subjectKind = discoverSubjectKind(media);
  const subjectId = `tmdb:${title.id}`;
  const catalogKey = catalogKeyOf(media, subjectKind, subjectId);
  const raw = title.raw;
  const dateRaw = media === "movie" ? rawString(raw, "release_date") : rawString(raw, "first_air_date");
  const parsedDate = parseProviderDate(dateRaw ?? (title.year === null ? "" : String(title.year)), "date");
  const genres = discoverGenresFromRaw(raw);
  const poster = title.artwork.find((art) => art.kind === "poster")?.path ?? null;
  const backdrop = title.artwork.find((art) => art.kind === "backdrop")?.path ?? null;
  return {
    id: catalogKey,
    mediaType: media,
    subjectKind,
    provider: "tmdb",
    providerId: title.id,
    subjectId,
    catalogKey,
    title: title.title,
    originalTitle: title.originalTitle,
    year: title.year,
    date: parsedDate.value,
    overview: title.overview,
    posterPath: poster,
    backdropPath: backdrop,
    genreIds: genres.ids,
    genres: title.genres.length > 0 ? title.genres : genres.names,
    popularity: rawNumber(raw, "popularity"),
    voteAverage: rawNumber(raw, "vote_average"),
    voteCount: rawNumber(raw, "vote_count"),
    originalLanguage: rawString(raw, "original_language"),
    state: DISCOVER_CARD_STATE.new,
  };
}

export function discoverMetadataForTitle(
  card: DiscoverCard,
  title: ScreenTitle,
  now: string,
  existing: SubjectMetadataRecord | null,
): SubjectMetadataRecord {
  const posterArt = title.artwork.find((art) => art.kind === "poster");
  const backdropArt = title.artwork.find((art) => art.kind === "backdrop");
  const onlinePoster: ArtworkRef | null =
    posterArt === undefined
      ? null
      : {
          kind: "provider",
          provider: "tmdb",
          path: posterArt.path,
          size: "w342",
          source: "tmdb",
        };
  const onlineBackdrop: ArtworkRef | null =
    backdropArt === undefined
      ? null
      : {
          kind: "provider",
          provider: "tmdb",
          path: backdropArt.path,
          size: "w780",
          source: "tmdb",
        };
  const poster =
    existing?.poster?.kind === "local" || existing?.poster?.kind === "embedded"
      ? existing.poster
      : (onlinePoster ?? existing?.poster ?? null);
  const backdrop =
    existing?.backdrop?.kind === "local"
      ? existing.backdrop
      : (onlineBackdrop ?? existing?.backdrop ?? null);
  return {
    catalogKey: card.catalogKey,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    name: title.title,
    sortName: title.originalTitle ?? title.title,
    year: title.year,
    overview: title.overview,
    provider: "tmdb",
    providerId: card.providerId,
    poster,
    backdrop,
    details: existing?.details ?? null,
    artwork: existing?.artwork ?? [],
    localNfoPath: existing?.localNfoPath ?? null,
    localArt: existing?.localArt ?? [],
    provenance: { ...(existing?.provenance ?? {}), discover: "want" },
    state: existing?.state === undefined || existing.state === "missing" ? "online" : existing.state,
    fetchedAt: now,
    updatedAt: now,
  };
}

export function aliasKeyForCard(card: DiscoverCard): string {
  return discoverAliasKey(card.provider, card.providerId, card.subjectKind);
}

/** The original title only when the card's display title is a localized variant. */
function cardOriginalTitle(card: DiscoverCard): string | null {
  const original = card.originalTitle?.trim() ?? "";
  return original === "" || original === card.title.trim() ? null : original;
}

export function planMovieWant(
  card: DiscoverCard,
  now: string,
  quality?: WantedQuality,
): WantedItemInput {
  const subjectName = card.year === null ? card.title : `${card.title} (${card.year})`;
  const originalTitle = cardOriginalTitle(card);
  return {
    domainId: MOVIE_FEATURE_DOMAIN_ID,
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: card.subjectId,
    subjectName,
    state: WANTED_STATE.wanted,
    reason: "wanted from Discover",
    reasonCode: WANTED_REASON.discover,
    runId: null,
    ...(quality === undefined ? {} : { quality }),
    ...(card.date === "" ? {} : { releaseDate: card.date }),
    ...(originalTitle === null ? {} : { originalTitle }),
    at: now,
  };
}

/**
 * Latest aired season for `latest`; every aired season for `all`.
 *
 * Season 0 is specials and is never what "want the show" means. A future season
 * is not aired and is left to the series policy's forward tracking. When no
 * season has an air date at all, seasons with an episode count are used rather
 * than pretending there was no show.
 */
export function tvWantSeasons(
  seasons: readonly ScreenSeason[],
  mode: TvWantMode,
  now: string,
): number[] {
  const numbers = airedTvSeasons(seasons, now);
  if (mode === "latest") {
    const latest = numbers.at(-1);
    return latest === undefined ? [] : [latest];
  }
  return numbers;
}

export function tvWantTracking(mode: TvWantMode): "future" | "all" {
  return mode === "all" ? "all" : "future";
}

export function planTvWant(
  card: DiscoverCard,
  seasons: readonly ScreenSeason[],
  mode: TvWantMode,
  now: string,
  quality?: WantedQuality,
): TvWantPlan {
  const seasonNumbers = tvWantSeasons(seasons, mode, now);
  const originalTitle = cardOriginalTitle(card);
  const wantedItems = seasonNumbers.map((season): WantedItemInput => {
    const identity = tvIdentify({
      seriesId: card.subjectId,
      seriesTitle: card.title,
      season,
    });
    return {
      domainId: TV_EPISODE_DOMAIN_ID,
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: identity.subjectId,
      subjectName: identity.subjectName,
      state: WANTED_STATE.wanted,
      reason: "wanted from Discover",
      reasonCode: WANTED_REASON.discover,
      runId: null,
      ...(quality === undefined ? {} : { quality }),
      ...(originalTitle === null ? {} : { originalTitle }),
      at: now,
    };
  });
  return {
    mode,
    tracking: tvWantTracking(mode),
    seasonNumbers,
    wantedItems,
  };
}

export function wantPolicyFor(
  card: DiscoverCard,
  tracking: "future" | "all",
  now: string,
  actor: string,
  existing: SubjectPolicyRecord | null,
): SubjectPolicyRecord {
  return {
    catalogKey: card.catalogKey,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    tracking,
    favourite: existing?.favourite ?? false,
    priority: existing?.priority ?? 0,
    origin: "manual",
    reason: "wanted from Discover",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    updatedBy: actor,
  };
}

export function dismissPolicyFor(
  card: DiscoverCard,
  now: string,
  actor: string,
  existing: SubjectPolicyRecord | null,
): SubjectPolicyRecord {
  return {
    catalogKey: card.catalogKey,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    tracking: "never",
    favourite: existing?.favourite ?? false,
    priority: existing?.priority ?? 0,
    origin: "manual",
    reason: "not interested from Discover",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    updatedBy: actor,
  };
}

/** Map a title to its series seasons without a second service import. */
export async function seasonsForTitle(
  service: ScreenMetadataService,
  title: ScreenTitle,
): Promise<ScreenSeason[]> {
  if (title.kind !== "series") return [];
  return service.seasons(title.id);
}
