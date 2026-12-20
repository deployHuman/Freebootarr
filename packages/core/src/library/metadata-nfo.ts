/**
 * Pure NFO and metadata JSON builders, plus the cast/artwork naming helpers
 * the metadata writer plans from.
 *
 * Split out of `metadata-write.ts` so the document builders stay free of the
 * file-system and journal side of the writer; nothing here imports it.
 */

import path from "node:path";

import { CONFIG } from "../config/index.js";
import type { ScreenArtwork, ScreenCastMember, ScreenEpisode } from "../metadata/screen.js";
import type {
  ArtworkRef,
  MetadataArtworkEntry,
  MetadataArtworkKind,
  SubjectMetadataRecord,
} from "./catalog.js";
import { imageExtensionFromPath } from "./image-formats.js";

export interface MetadataWriteAlias {
  readonly provider: string;
  readonly providerId: string;
}

function cleanXmlText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Machine-readable sidecar for a movie or series metadata record. */
export function buildMetadataJson(
  record: SubjectMetadataRecord,
  aliases: readonly MetadataWriteAlias[] = [],
): string {
  return `${JSON.stringify({
    schema: "freebootarr.media.metadata.v1",
    mediaType: record.mediaType,
    subjectKind: record.subjectKind,
    subjectId: record.subjectId,
    name: record.name,
    sortName: record.sortName,
    year: record.year,
    overview: record.overview,
    provider: record.provider,
    providerId: record.providerId,
    aliases: providerPairs(record, aliases),
    poster: record.poster,
    backdrop: record.backdrop,
    details: record.details,
    artwork: record.artwork,
  }, null, 2)}\n`;
}

function providerPairs(
  record: SubjectMetadataRecord,
  aliases: readonly MetadataWriteAlias[],
): MetadataWriteAlias[] {
  const pairs: MetadataWriteAlias[] = [];
  const seen = new Set<string>();
  const add = (provider: string, providerId: string): void => {
    const cleanProvider = provider.trim().toLowerCase();
    const cleanId = providerId.trim();
    if (!/^[a-z0-9_-]+$/.test(cleanProvider) || cleanId.length === 0) return;
    const key = `${cleanProvider}:${cleanId}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push({ provider: cleanProvider, providerId: cleanId });
  };
  if (record.provider !== null && record.providerId !== null) {
    add(record.provider, record.providerId);
  }
  for (const alias of aliases) add(alias.provider, alias.providerId);
  return pairs;
}

const LEGACY_ID_TAGS: Readonly<Record<string, string>> = {
  tmdb: "tmdbid",
  tvdb: "tvdbid",
  imdb: "imdbid",
};

function artworkPublicUrl(
  ref: ArtworkRef | null | undefined,
  preferOriginal = true,
): string | null {
  if (ref === null || ref === undefined || ref.kind !== "provider") return null;
  const rawPath = ref.path?.trim() ?? "";
  if (ref.provider === "fanarttv") return rawPath.startsWith("https://assets.fanart.tv/") ? rawPath : null;
  if (ref.provider !== "tmdb" || !rawPath.startsWith("/")) return null;
  const size = preferOriginal ? "original" : (ref.size ?? "original");
  return `https://image.tmdb.org/t/p/${size}${rawPath}`;
}

function artworkEntriesOf(record: SubjectMetadataRecord, kind: MetadataArtworkKind): MetadataArtworkEntry[] {
  const entries = record.artwork.filter((entry) => entry.kind === kind);
  if (entries.length > 0) return entries;
  if (kind === "poster" && record.poster !== null) {
    return [{ kind: "poster", ref: record.poster }];
  }
  if (kind === "backdrop" && record.backdrop !== null) {
    return [{ kind: "backdrop", ref: record.backdrop }];
  }
  return [];
}

function seasonPosterUrl(poster: ScreenArtwork | null): string | null {
  if (poster === null) return null;
  return `https://image.tmdb.org/t/p/original${poster.path}`;
}

/**
 * Kodi/TMM-style NFO document for one movie or series metadata record.
 *
 * The tag names follow what Jellyfin's local NFO reader and Kodi both read:
 * plot/outline, ratings, uniqueids, genres, studios, directors and writers, and
 * actor blocks with role, order and headshot. A rich TMDB refresh fills the
 * facts; a record without them refuses a write instead of replacing a TMM NFO
 * with a bare title.
 */
export interface MetadataNfoOptions {
  /**
   * The `<thumb>` for one cast member, or null to leave the block without a
   * headshot. Defaults to the TMDb URL the cast member carries.
   */
  readonly actorThumb?: (member: ScreenCastMember) => string | null;
}

/** The folder at a library root where local actor headshots live (Kodi's name). */
export const ACTOR_IMAGE_DIRECTORY = ".actors";

/** The TMDb URL a cast member's headshot lives at; null without a profile. */
export function castThumbUrl(member: ScreenCastMember): string | null {
  if (member.profilePath === null) return null;
  return `https://image.tmdb.org/t/p/h632${member.profilePath}`;
}

export interface CastImagePlan {
  readonly member: ScreenCastMember;
  readonly ref: ArtworkRef;
  readonly fileName: string;
  /** The unsuffixed `<name>.<ext>` this plan starts from. */
  readonly baseFileName: string;
}

function actorImageExtension(profilePath: string): string {
  return imageExtensionFromPath(profilePath);
}

/**
 * A person's name as a file name Kodi and Jellyfin both find: the name stays
 * readable (spaces kept, unlike every other generated name) and only
 * characters a filesystem refuses become spaces.
 */
function safeActorFileName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  const cut = cleaned.length > 120 ? cleaned.slice(0, 120).trim() : cleaned;
  return cut.length > 0 ? cut : "actor";
}

/**
 * The cast members whose headshots a local write downloads, in billing order.
 *
 * A TMDb credit list routinely runs to fifty names; copying every face would
 * multiply the disk cost for people a cast list shows below the fold. The cap
 * lives in `library.cast_image_limit`; everyone else keeps name and role. Two
 * credits with the same name share one file when they share the photo.
 */
export function planCastImages(
  metadata: SubjectMetadataRecord,
  limit: number = CONFIG.library.castImageLimit.default,
): readonly CastImagePlan[] {
  const cast = (metadata.details?.cast ?? [])
    .map((member, index) => ({ member, index }))
    .filter((entry) => entry.member.profilePath !== null);
  cast.sort((left, right) => {
    const leftOrder = left.member.order ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = right.member.order ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder || left.index - right.index;
  });
  const chosen = cast.slice(0, Math.max(0, Math.trunc(limit)));
  const owners = new Map<string, string>();
  const plans: CastImagePlan[] = [];
  for (const { member } of chosen) {
    const profilePath = member.profilePath;
    if (profilePath === null) continue;
    const extension = actorImageExtension(profilePath);
    const base = safeActorFileName(member.name);
    const baseFileName = `${base}.${extension}`;
    let fileName = baseFileName;
    let suffix = 1;
    while (owners.has(fileName.toLowerCase()) && owners.get(fileName.toLowerCase()) !== profilePath) {
      suffix += 1;
      const tag = suffix === 2 && member.id !== null ? member.id : String(suffix);
      fileName = `${base} (${tag}).${extension}`;
    }
    if (owners.has(fileName.toLowerCase())) continue;
    owners.set(fileName.toLowerCase(), profilePath);
    plans.push({
      member,
      fileName,
      baseFileName,
      ref: {
        kind: "provider",
        provider: "tmdb",
        path: profilePath,
        size: "h632",
        source: "tmdb",
      },
    });
  }
  return plans;
}

/**
 * The path written into an NFO for a file under the library root.
 *
 * A media server may mount the same tree at another prefix — this app sees
 * `/movies`, Jellyfin sees `/media/movies` — so the setting names that prefix
 * and the relative part is joined to it. Blank keeps this app's own path.
 */
export function mediaServerPath(rootReal: string, target: string, mappedRoot: string): string {
  const base = mappedRoot.trim().replace(/\/+$/u, "");
  if (base === "") return target;
  const relative = path.relative(rootReal, target);
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) return target;
  return path.posix.join(base, ...relative.split(path.sep));
}

export function buildMetadataNfo(
  record: SubjectMetadataRecord,
  aliases: readonly MetadataWriteAlias[] = [],
  options: MetadataNfoOptions = {},
): string {
  const rootElement = record.mediaType === "movie" ? "movie" : "tvshow";
  const details = record.details;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<${rootElement}>`,
  ];
  const add = (tag: string, value: string | number | null | undefined): void => {
    if (value === null || value === undefined) return;
    const text = typeof value === "number" ? String(value) : cleanXmlText(value.trim());
    if (text.length === 0) return;
    lines.push(`  <${tag}>${text}</${tag}>`);
  };
  add("title", record.name);
  add("originaltitle", details?.originalTitle ?? record.name);
  add("sorttitle", record.sortName ?? record.name);
  if (record.mediaType === "tv") add("showtitle", record.name);
  add("year", record.year);
  if (details?.rating != null) {
    lines.push("  <ratings>");
    lines.push('    <rating name="themoviedb" max="10" default="true">');
    lines.push(`      <value>${details.rating.value}</value>`);
    lines.push(`      <votes>${details.rating.votes}</votes>`);
    lines.push("    </rating>");
    lines.push("  </ratings>");
  }
  add("plot", record.overview ?? "");
  add("outline", record.overview ?? "");
  add("tagline", details?.tagline ?? null);
  add("runtime", details?.runtimeMinutes ?? null);
  add("premiered", details?.releaseDate ?? null);
  if (record.mediaType === "tv" && details?.status?.toLowerCase() === "ended") {
    add("enddate", details.endDate);
  }
  add("status", details?.status ?? null);
  add("homepage", details?.homepage ?? null);
  if (details?.certification != null) {
    add("mpaa", details.certification);
    add("certification", details.certification);
  }
  if (details?.collection != null) {
    lines.push("  <set>");
    lines.push(`    <name>${cleanXmlText(details.collection.name)}</name>`);
    if (details.collection.overview !== null) {
      lines.push(`    <overview>${cleanXmlText(details.collection.overview)}</overview>`);
    }
    lines.push("  </set>");
  }
  const pairs = providerPairs(record, aliases);
  pairs.forEach((pair, index) => {
    const fallback = index === 0 ? ' default="true"' : "";
    lines.push(
      `  <uniqueid type="${pair.provider}"${fallback}>${cleanXmlText(pair.providerId)}</uniqueid>`,
    );
  });
  for (const [provider, tag] of Object.entries(LEGACY_ID_TAGS)) {
    const pair = pairs.find((entry) => entry.provider === provider);
    if (pair !== undefined) add(tag, pair.providerId);
  }
  const legacyId =
    record.mediaType === "movie"
      ? (details?.imdbId ?? pairs.find((entry) => entry.provider === "imdb")?.providerId ?? null)
      : (details?.tvdbId ??
        pairs.find((entry) => entry.provider === "tvdb")?.providerId ??
        details?.imdbId ??
        null);
  add("id", legacyId);
  if (record.mediaType === "tv") {
    const guide: Record<string, string> = {};
    if (record.provider === "tmdb" && record.providerId !== null) guide.tmdb = record.providerId;
    for (const pair of pairs) {
      if (pair.provider === "imdb" || pair.provider === "tvdb" || pair.provider === "tmdb") {
        guide[pair.provider] = pair.providerId;
      }
    }
    if (Object.keys(guide).length > 0) {
      lines.push(`  <episodeguide>${cleanXmlText(JSON.stringify(guide))}</episodeguide>`);
    }
  }
  for (const genre of details?.genres ?? []) add("genre", genre);
  for (const country of details?.countries ?? []) add("country", country);
  for (const studio of details?.studios ?? []) add("studio", studio);
  for (const keyword of details?.keywords ?? []) add("tag", keyword);
  for (const director of details?.directors ?? []) add("director", director);
  for (const writer of details?.writers ?? []) add("credits", writer);
  if (record.mediaType === "tv") {
    for (const creator of details?.creators ?? []) add("credits", creator);
  }
  if (record.mediaType === "tv" && details?.seasons !== undefined) {
    for (const season of details.seasons) {
      if (season.name !== null) {
        lines.push(
          `  <namedseason number="${season.seasonNumber}">${cleanXmlText(season.name)}</namedseason>`,
        );
      }
      if (season.overview !== null) {
        lines.push(
          `  <seasonplot number="${season.seasonNumber}">${cleanXmlText(season.overview)}</seasonplot>`,
        );
      }
    }
  }
  const posterUrl = artworkPublicUrl(artworkEntriesOf(record, "poster")[0]?.ref);
  if (posterUrl !== null) {
    lines.push(`  <thumb aspect="poster">${cleanXmlText(posterUrl)}</thumb>`);
  }
  const logoUrl = artworkPublicUrl(artworkEntriesOf(record, "logo")[0]?.ref);
  if (logoUrl !== null) {
    lines.push(`  <thumb aspect="clearlogo">${cleanXmlText(logoUrl)}</thumb>`);
  }
  const backdropUrls = artworkEntriesOf(record, "backdrop")
    .map((entry) => artworkPublicUrl(entry.ref))
    .filter((url): url is string => url !== null)
    .slice(0, 3);
  if (backdropUrls.length > 0) {
    lines.push("  <fanart>");
    for (const url of backdropUrls) lines.push(`    <thumb>${cleanXmlText(url)}</thumb>`);
    lines.push("  </fanart>");
  }
  if (record.mediaType === "tv") {
    for (const season of details?.seasons ?? []) {
      const url = seasonPosterUrl(season.poster);
      if (url === null) continue;
      lines.push(
        `  <thumb aspect="poster" season="${season.seasonNumber}" type="season">${cleanXmlText(url)}</thumb>`,
      );
    }
  }
  for (const member of details?.cast ?? []) {
    lines.push("  <actor>");
    lines.push(`    <name>${cleanXmlText(member.name)}</name>`);
    if (member.character !== null) lines.push(`    <role>${cleanXmlText(member.character)}</role>`);
    if (member.order !== null) lines.push(`    <order>${member.order}</order>`);
    const thumb = options.actorThumb === undefined
      ? castThumbUrl(member)
      : options.actorThumb(member);
    if (thumb !== null) {
      lines.push(`    <thumb>${cleanXmlText(thumb)}</thumb>`);
    }
    if (member.id !== null) {
      lines.push(`    <profile>https://www.themoviedb.org/person/${member.id}</profile>`);
      lines.push(`    <tmdbid>${cleanXmlText(member.id)}</tmdbid>`);
    }
    lines.push("  </actor>");
  }
  lines.push(`</${rootElement}>`);
  return `${lines.join("\n")}\n`;
}

function episodeStillUrl(still: ScreenArtwork | null): string | null {
  if (still === null) return null;
  return `https://image.tmdb.org/t/p/original${still.path}`;
}

/** Kodi/Plex episode NFO for one episode of a series metadata record. */
export function buildEpisodeNfo(
  record: SubjectMetadataRecord,
  episode: ScreenEpisode,
): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    "<episodedetails>",
  ];
  const add = (tag: string, value: string | number | null | undefined): void => {
    if (value === null || value === undefined) return;
    const text = typeof value === "number" ? String(value) : cleanXmlText(value.trim());
    if (text.length === 0) return;
    lines.push(`  <${tag}>${text}</${tag}>`);
  };
  add("title", episode.title ?? `Episode ${episode.episodeNumber}`);
  add("showtitle", record.name);
  add("season", episode.seasonNumber);
  add("episode", episode.episodeNumber);
  add("plot", episode.overview ?? "");
  add("aired", episode.airDate);
  add("premiered", episode.airDate);
  add("runtime", episode.runtimeMinutes);
  const id = episode.id?.trim() ?? "";
  if (id.length > 0) {
    lines.push(`  <uniqueid type="tmdb" default="true">${cleanXmlText(id)}</uniqueid>`);
  }
  const still = episodeStillUrl(episode.still);
  if (still !== null) add("thumb", still);
  lines.push("</episodedetails>");
  return `${lines.join("\n")}\n`;
}
