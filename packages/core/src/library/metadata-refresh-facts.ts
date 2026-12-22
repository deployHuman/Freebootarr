/**
 * The fact and evidence helpers a metadata refresh compares.
 *
 * Local readers, sidecar art, provider ids, search candidates and the metadata
 * state are turned into plain values here. Nothing in this module writes or
 * calls a provider; `metadata-refresh.ts` owns the sweep that uses them.
 */

import path from "node:path";

import type { MediaType } from "../domain.js";
import type { FanartTvArtwork } from "../metadata/fanarttv.js";
import type {
  ScreenMetadataService,
  ScreenSearchCandidate,
  ScreenSeason,
  ScreenTitle,
} from "../metadata/screen.js";
import { ProviderError } from "../metadata/types.js";
import {
  METADATA_ARTWORK_KINDS,
  type ArtworkRef,
  type CatalogMetadataState,
  type MetadataArtworkEntry,
  type MetadataCandidateInput,
  type SubjectMetadataRecord,
} from "./catalog.js";
import type {
  LocalArtworkRef,
  LocalMetadataResult,
  LocalProviderIds,
  LocalScreenMetadata,
} from "./local-metadata.js";

export interface MetadataRefreshSubject {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  /** Canonical for TV: `series`, not the episode row's kind. */
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly files: readonly string[];
  readonly lastAddedAt: string | null;
}

export interface LocalFacts {
  readonly title: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly providerIds: LocalProviderIds;
  readonly artwork: readonly LocalArtworkRef[];
  /** A cover carried by the media file itself, not a sidecar. */
  readonly embeddedPoster: ArtworkRef | null;
  readonly nfoPath: string | null;
  readonly warnings: readonly string[];
}

export interface ExistingFacts {
  readonly name: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly provider: string | null;
  readonly providerId: string | null;
  readonly poster: ArtworkRef | null;
  readonly backdrop: ArtworkRef | null;
}

export function emptyLocal(): LocalFacts {
  return {
    title: null,
    year: null,
    overview: null,
    providerIds: {},
    artwork: [],
    embeddedPoster: null,
    nfoPath: null,
    warnings: [],
  };
}

export function hasLocalFacts(facts: LocalFacts): boolean {
  return (
    facts.title !== null ||
    facts.year !== null ||
    facts.overview !== null ||
    facts.artwork.length > 0 ||
    facts.embeddedPoster !== null ||
    facts.providerIds.tmdb !== undefined ||
    facts.providerIds.tvdb !== undefined ||
    facts.providerIds.imdb !== undefined
  );
}

export function mergeLocal(left: LocalFacts, right: LocalFacts): LocalFacts {
  return {
    title: left.title ?? right.title,
    year: left.year ?? right.year,
    overview: left.overview ?? right.overview,
    providerIds: { ...right.providerIds, ...left.providerIds },
    artwork: [...left.artwork, ...right.artwork],
    embeddedPoster: left.embeddedPoster ?? right.embeddedPoster,
    nfoPath: left.nfoPath ?? right.nfoPath,
    warnings: [...left.warnings, ...right.warnings],
  };
}

export function screenDirsOf(file: string): string[] {
  const parent = path.dirname(file);
  const grandparent = path.dirname(parent);
  const great = path.dirname(grandparent);
  return [...new Set([parent, grandparent, great])].filter(
    (directory) => directory !== "." && directory !== path.parse(directory).root,
  );
}

export function albumDirsOf(file: string): string[] {
  const parent = path.dirname(file);
  const grandparent = path.dirname(parent);
  return [...new Set([parent, grandparent])].filter(
    (directory) => directory !== "." && directory !== path.parse(directory).root,
  );
}

export function localFactsOfScreen(result: LocalMetadataResult<LocalScreenMetadata>): LocalFacts {
  const metadata = result.metadata;
  return {
    title: metadata.title ?? metadata.seriesTitle,
    year: metadata.year,
    overview: metadata.overview,
    providerIds: metadata.providerIds,
    artwork: metadata.artwork,
    embeddedPoster: null,
    nfoPath: metadata.nfoPath,
    warnings: result.warnings,
  };
}

export function providerFromIds(
  ids: LocalProviderIds,
): { readonly provider: string; readonly id: string } | null {
  if (ids.tmdb !== undefined) return { provider: "tmdb", id: ids.tmdb };
  if (ids.tvdb !== undefined) return { provider: "tvdb", id: ids.tvdb };
  if (ids.imdb !== undefined) return { provider: "imdb", id: ids.imdb };
  return null;
}

export function providerFromSubjectId(
  subjectId: string,
): { readonly provider: string; readonly id: string } | null {
  const match = /^(tmdb|tvdb|imdb|musicbrainz|release):(.+)$/i.exec(subjectId.trim());
  if (match === null) return null;
  const provider = (match[1] ?? "").toLowerCase();
  const id = (match[2] ?? "").trim();
  if (id.length === 0) return null;
  if (provider === "release") return { provider: "musicbrainz", id };
  return { provider, id };
}

export function cleanName(name: string): { readonly title: string; readonly year: number | null } {
  const match = /^(.*?)\s*(?:\((\d{4})\)|\[(\d{4})\])?\s*$/.exec(name.trim());
  const title = (match?.[1] ?? name).trim();
  const yearText = match?.[2] ?? match?.[3] ?? null;
  const year = yearText === null ? null : Number(yearText);
  return {
    title: title.length === 0 ? name.trim() : title,
    year: Number.isInteger(year) && year !== null && year >= 1800 && year <= 2200 ? year : null,
  };
}

export function localPoster(artwork: readonly LocalArtworkRef[]): ArtworkRef | null {
  const found =
    artwork.find((art) => art.kind === "poster") ??
    artwork.find((art) => art.kind === "season-poster");
  return found === undefined
    ? null
    : { kind: "local", path: found.path, source: "local-nfo" };
}

export function posterOf(local: LocalFacts): ArtworkRef | null {
  return localPoster(local.artwork) ?? local.embeddedPoster;
}

export function localBackdrop(artwork: readonly LocalArtworkRef[]): ArtworkRef | null {
  const found =
    artwork.find((art) => art.kind === "backdrop") ?? artwork.find((art) => art.kind === "banner");
  return found === undefined
    ? null
    : { kind: "local", path: found.path, source: "local-nfo" };
}

export function localArtRefs(artwork: readonly LocalArtworkRef[]): ArtworkRef[] {
  return artwork.map((art) => ({ kind: "local", path: art.path, source: "local-nfo" }));
}

export function onlinePoster(details: ScreenTitle | null): ArtworkRef | null {
  const found = details?.artwork.find((art) => art.kind === "poster");
  return found === undefined
    ? null
    : { kind: "provider", provider: "tmdb", path: found.path, size: "w342", source: "tmdb" };
}

export function onlineBackdrop(details: ScreenTitle | null): ArtworkRef | null {
  const found = details?.artwork.find((art) => art.kind === "backdrop");
  return found === undefined
    ? null
    : { kind: "provider", provider: "tmdb", path: found.path, size: "w780", source: "tmdb" };
}

export function artworkEntries(
  details: ScreenTitle,
  fanart: readonly FanartTvArtwork[] = [],
): MetadataArtworkEntry[] {
  const entries: MetadataArtworkEntry[] = [];
  const seen = new Set<string>();
  const imageExtensions = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const supportedImage = (path: string): boolean => {
    const slash = path.lastIndexOf("/");
    const dot = path.lastIndexOf(".");
    return dot > slash && imageExtensions.has(path.slice(dot).toLowerCase());
  };
  for (const art of details.artwork) {
    if (art.kind === "still") continue;
    if (!supportedImage(art.path)) continue;
    const kind = METADATA_ARTWORK_KINDS.find((candidate) => candidate === art.kind);
    if (kind === undefined) continue;
    const key = `${kind}:${art.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      kind,
      ref: {
        kind: "provider",
        provider: "tmdb",
        path: art.path,
        size: "original",
        source: "tmdb",
      },
    });
  }
  const ranked = [...fanart].sort((left, right) => {
    const leftLang = left.language === null || left.language === "en" ? 1 : 0;
    const rightLang = right.language === null || right.language === "en" ? 1 : 0;
    if (leftLang !== rightLang) return rightLang - leftLang;
    return right.likes - left.likes;
  });
  for (const art of ranked) {
    if (!supportedImage(art.url)) continue;
    const kind = METADATA_ARTWORK_KINDS.find((candidate) => candidate === art.kind);
    if (kind === undefined) continue;
    const key = `${kind}:${art.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      kind,
      ref: {
        kind: "provider",
        provider: "fanarttv",
        path: art.url,
        size: "original",
        source: "fanarttv",
      },
    });
  }
  return entries;
}

export interface OnlineResult {
  readonly details: ScreenTitle | null;
  readonly candidates: readonly ScreenSearchCandidate[];
  readonly review: boolean;
  readonly warnings: readonly string[];
}

/** A rejected credential is terminal for the sweep, not a per-title warning. */
export function authFailure(service: "TMDB" | "Fanart.tv", error: ProviderError): ProviderError {
  const credential = service === "TMDB" ? "TMDb credential" : "Fanart.tv API key";
  return new ProviderError(
    "auth",
    `${service} rejected the configured API key. Metadata refresh stopped so it does not ` +
      `repeat the refused request; fix the ${credential} in Settings → Connections → Metadata ` +
      "and test it there.",
    error.status === null ? {} : { status: error.status },
  );
}

export function existingFacts(existing: SubjectMetadataRecord | null): ExistingFacts {
  return existing === null
    ? {
        name: null,
        year: null,
        overview: null,
        provider: null,
        providerId: null,
        poster: null,
        backdrop: null,
      }
    : {
        name: existing.name,
        year: existing.year,
        overview: existing.overview,
        provider: existing.provider,
        providerId: existing.providerId,
        poster: existing.poster,
        backdrop: existing.backdrop,
      };
}

export function stateOf(input: {
  readonly local: LocalFacts;
  readonly online: ScreenTitle | null;
  readonly coverArt: ArtworkRef | null;
  readonly review: boolean;
}): CatalogMetadataState {
  if (input.review) return "review";
  const hasLocal = hasLocalFacts(input.local);
  if (hasLocal) {
    const complete =
      input.local.title !== null &&
      (input.local.year !== null || input.local.overview !== null) &&
      posterOf(input.local) !== null;
    return complete ? "local" : "partial";
  }
  if (input.coverArt !== null) return "online";
  return input.online === null ? "missing" : "online";
}

const MUSIC_RELEASE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function musicReleaseIdOf(subject: MetadataRefreshSubject): string | null {
  const raw = subject.subjectId.trim();
  if (MUSIC_RELEASE_ID.test(raw)) return raw;
  const prefixed = /^(?:release|musicbrainz):(.+)$/i.exec(raw);
  const id = prefixed?.[1]?.trim();
  return id !== undefined && MUSIC_RELEASE_ID.test(id) ? id : null;
}

export function candidatesFor(input: {
  readonly subject: MetadataRefreshSubject;
  readonly candidates: readonly ScreenSearchCandidate[];
  readonly local: LocalFacts;
  readonly title: string;
  readonly year: number | null;
  readonly at: string;
}): MetadataCandidateInput[] {
  return input.candidates.map((candidate) => ({
    catalogKey: input.subject.catalogKey,
    mediaType: input.subject.mediaType,
    subjectName: input.subject.name,
    provider: "tmdb",
    providerId: candidate.id,
    kind: candidate.kind === "movie" ? "movie" : "series",
    name: candidate.title,
    originalTitle: candidate.originalTitle,
    overview: candidate.overview,
    posterPath: candidate.poster?.path ?? null,
    year: candidate.year,
    score: candidate.score,
    source: "online",
    evidence: {
      query: input.title,
      year: input.year,
      localNfo: input.local.nfoPath,
      localProviderIds: input.local.providerIds,
    },
    createdAt: input.at,
  }));
}

export function seasonsToEnrich(
  seasons: readonly ScreenSeason[],
  wanted: ReadonlySet<number>,
): readonly ScreenSeason[] {
  return seasons.filter(
    (season) =>
      (wanted.size === 0 || wanted.has(season.seasonNumber)) &&
      (season.episodeCount === null || season.episodeCount > 0),
  );
}

export function needsEpisodeEnrichment(
  seasons: readonly ScreenSeason[],
  wanted: ReadonlySet<number>,
): boolean {
  return seasonsToEnrich(seasons, wanted).some((season) => season.episodes === undefined);
}

export function resolveScreen(deps: {
  readonly screen: ScreenMetadataService | null | (() => ScreenMetadataService | null);
}): ScreenMetadataService | null {
  return typeof deps.screen === "function" ? deps.screen() : deps.screen;
}
