/**
 * MusicBrainz release facts for music enrichment.
 *
 * The provider port keeps the untouched release payload in `raw` because the
 * track list, label info and credit join phrases are not all modelled by the
 * generic entity shape. This module turns that payload into one canonical
 * release fact sheet, matches its tracks to the files on disk without guessing,
 * and renders the tag map and sidecars the enrichment writer uses.
 */

import type { ProviderCandidate } from "../metadata/types.js";
import { foldKey } from "../text/index.js";
import type { MusicMetadataTagFields } from "../settings/specs.js";

export interface MusicBrainzTrack {
  readonly disc: number;
  readonly track: number;
  readonly title: string;
  readonly trackId: string | null;
  readonly recordingId: string | null;
  readonly lengthMs: number | null;
  readonly artist: string | null;
  readonly isrcs: readonly string[];
  readonly composer: string | null;
}

export interface MusicBrainzReleaseMetadata {
  readonly releaseId: string;
  readonly title: string;
  readonly artist: string;
  readonly artistId: string | null;
  readonly albumArtist: string;
  readonly albumArtistId: string | null;
  readonly date: string | null;
  readonly year: number | null;
  readonly country: string | null;
  readonly status: string | null;
  readonly barcode: string | null;
  readonly label: string | null;
  readonly catalogNumber: string | null;
  readonly releaseGroupId: string | null;
  readonly releaseGroupTitle: string | null;
  readonly releaseType: string | null;
  readonly releaseGroupPrimaryType: string | null;
  readonly releaseGroupSecondaryTypes: readonly string[];
  readonly firstReleaseDate: string | null;
  readonly genres: readonly string[];
  readonly mediaFormat: string | null;
  readonly discCount: number;
  readonly trackCount: number;
  readonly tracks: readonly MusicBrainzTrack[];
}

export interface MusicFileTagFacts {
  readonly path: string;
  readonly title: string | null;
  readonly track: number | null;
  readonly disc: number | null;
  readonly durationMs: number | null;
  readonly album: string | null;
  readonly artist: string | null;
  readonly albumArtist: string | null;
  readonly date: string | null;
  readonly releaseId: string | null;
}

export interface TrackMatchResult {
  /** Track matched to each input file, in file order; null when unmatched. */
  readonly matched: readonly (MusicBrainzTrack | null)[];
  readonly unmatchedFiles: readonly number[];
  readonly unmatchedTracks: number;
  readonly ambiguous: boolean;
  readonly reason: string | null;
}

type Rec = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRec(value: unknown): value is Rec {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function uniqueStrings(values: readonly (string | null)[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (value === null) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

interface CreditInfo {
  readonly name: string;
  readonly artistId: string | null;
}

function parseCredit(value: unknown): CreditInfo {
  const entries = arr(value);
  if (entries.length === 0) {
    if (isRec(value) && isRec(value.artist)) {
      const name = nonEmpty(value.name) ?? nonEmpty(value.artist.name) ?? "";
      return { name, artistId: nonEmpty(value.artist.id) };
    }
    return { name: "", artistId: null };
  }
  let name = "";
  let artistId: string | null = null;
  for (const entry of entries) {
    if (!isRec(entry)) continue;
    const artist = isRec(entry.artist) ? entry.artist : null;
    const entryName = nonEmpty(entry.name) ?? (artist === null ? null : nonEmpty(artist.name)) ?? "";
    name += entryName;
    if (isRec(entry.artist)) {
      const id = nonEmpty(entry.artist.id);
      if (id !== null) artistId ??= id;
    }
    const join = typeof entry.joinphrase === "string" ? entry.joinphrase : "";
    name += join;
  }
  return { name: name.trim(), artistId };
}

function parseDate(value: unknown): string | null {
  const text = nonEmpty(value);
  return text !== null && /^\d{4}(?:-\d{2})?(?:-\d{2})?$/.test(text) ? text : null;
}

function yearOf(date: string | null): number | null {
  if (date === null) return null;
  const match = /^(\d{4})/.exec(date);
  return match?.[1] === undefined ? null : Number(match[1]);
}

function stringsOf(value: unknown): string[] {
  return arr(value)
    .map((entry) => (typeof entry === "string" ? entry : isRec(entry) ? nonEmpty(entry.name) : null))
    .filter((entry): entry is string => entry !== null);
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function trackNumberOf(value: unknown, fallback: number): number {
  const text = typeof value === "string" ? value.trim() : "";
  const match = /\d+/.exec(text);
  const parsed = match === null ? Number.NaN : Number(match[0]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Parse one MusicBrainz release lookup payload. Returns null when the payload
 * does not name a release or has no tracks; a malformed nested entry is
 * skipped rather than guessed.
 */
export function parseMusicBrainzRelease(raw: unknown): MusicBrainzReleaseMetadata | null {
  if (!isRec(raw)) return null;
  const releaseId = nonEmpty(raw.id);
  const title = nonEmpty(raw.title);
  if (releaseId === null || title === null || !UUID.test(releaseId)) return null;
  const credit = parseCredit(raw["artist-credit"]);
  const releaseGroup = isRec(raw["release-group"]) ? raw["release-group"] : null;
  const releaseGroupId = releaseGroup === null ? null : nonEmpty(releaseGroup.id);
  const releaseGroupPrimaryType =
    releaseGroup === null ? null : nonEmpty(releaseGroup["primary-type"]);
  const releaseGroupSecondaryTypes = releaseGroup === null ? [] : stringsOf(releaseGroup["secondary-types"]);
  const releaseGroupTitle = releaseGroup === null ? null : nonEmpty(releaseGroup.title);
  const firstReleaseDate = releaseGroup === null ? null : parseDate(releaseGroup["first-release-date"]);
  const date = parseDate(raw.date) ?? firstReleaseDate;

  const labelNames: (string | null)[] = [];
  const catalogueNumbers: (string | null)[] = [];
  for (const entry of arr(raw["label-info"])) {
    if (!isRec(entry)) continue;
    const label = isRec(entry.label) ? nonEmpty(entry.label.name) : null;
    labelNames.push(label);
    catalogueNumbers.push(nonEmpty(entry["catalog-number"]));
  }

  const genres = uniqueStrings([
    ...stringsOf(raw.genres),
    ...stringsOf(raw.tags),
  ]).slice(0, 5);

  const tracks: MusicBrainzTrack[] = [];
  const media = arr(raw.media)
    .filter(isRec)
    .sort((left, right) => (finite(left.position) ?? 0) - (finite(right.position) ?? 0));
  let totalTracks = 0;
  media.forEach((medium, mediumIndex) => {
    const disc = finite(medium.position) ?? mediumIndex + 1;
    const mediumTracks = arr(medium.tracks).filter(isRec);
    mediumTracks.forEach((entry, trackIndex) => {
      const recording = isRec(entry.recording) ? entry.recording : null;
      const trackTitle = nonEmpty(entry.title) ?? (recording === null ? null : nonEmpty(recording.title));
      if (trackTitle === null) return;
      const trackCredit = recording === null ? { name: "", artistId: null } : parseCredit(recording["artist-credit"]);
      const rawIsrcs = [
        ...(recording === null ? [] : arr(recording.isrcs)),
        ...arr(entry.isrcs),
      ];
      const isrcs = uniqueStrings(
        rawIsrcs.map((isrc) => (typeof isrc === "string" ? nonEmpty(isrc) : isRec(isrc) ? nonEmpty(isrc.isrc) : null)),
      );
      const composerCredit = recording === null ? "" : parseCredit(recording["artist-credit"]).name;
      tracks.push({
        disc: Math.max(1, Math.trunc(disc)),
        // MusicBrainz keeps the display number (`A1` on a vinyl side) separate
        // from the track's sequential position on the medium. The position is
        // the canonical track number a tag needs; parsing digits out of `A1`
        // and `B1` collapses both sides to 1/2/3.
        track: positiveInteger(entry.position) ?? trackNumberOf(entry.number, trackIndex + 1),
        title: trackTitle,
        trackId: nonEmpty(entry.id),
        recordingId: recording === null ? null : nonEmpty(recording.id),
        lengthMs: finite(entry.length) ?? (recording === null ? null : finite(recording.length)),
        artist: trackCredit.name.length > 0 ? trackCredit.name : null,
        isrcs,
        composer: composerCredit.length > 0 ? composerCredit : null,
      });
      totalTracks += 1;
    });
  });
  if (tracks.length === 0) return null;

  const formats = uniqueStrings(media.map((medium) => nonEmpty(medium.format)));
  const status = nonEmpty(raw.status);
  const secondary = releaseGroupSecondaryTypes;
  const releaseType = [releaseGroupPrimaryType, ...secondary].filter((part): part is string => part !== null).join(" / ") || null;

  return {
    releaseId: releaseId.toLowerCase(),
    title,
    artist: credit.name,
    artistId: credit.artistId,
    albumArtist: credit.name,
    albumArtistId: credit.artistId,
    date,
    year: yearOf(date),
    country: nonEmpty(raw.country),
    status,
    barcode: nonEmpty(raw.barcode),
    label: uniqueStrings(labelNames).join(", ") || null,
    catalogNumber: uniqueStrings(catalogueNumbers).join(", ") || null,
    releaseGroupId,
    releaseGroupTitle,
    releaseType,
    releaseGroupPrimaryType,
    releaseGroupSecondaryTypes: secondary,
    firstReleaseDate,
    genres,
    mediaFormat: formats.join(", ") || null,
    discCount: Math.max(1, media.length),
    trackCount: totalTracks,
    tracks,
  };
}

function tokensOf(value: string | null): string[] {
  if (value === null) return [];
  const folded = foldKey(value);
  return folded.length === 0 ? [] : folded.split(" ");
}

function containsAll(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0) return true;
  const set = new Set(haystack);
  return needle.every((token) => set.has(token));
}

function overlapCount(left: readonly string[], right: readonly string[]): number {
  const set = new Set(right);
  return left.filter((token) => set.has(token)).length;
}

export interface MusicAlbumQuery {
  readonly artist: string | null;
  readonly album: string | null;
  readonly year: number | null;
  readonly trackCount: number;
}

export interface ScoredReleaseCandidate {
  readonly candidate: ProviderCandidate;
  readonly titleMatch: boolean;
  readonly artistMatch: boolean;
  readonly score: number;
}

/** Rank MusicBrainz release search hits against the album facts read from disk. */
export function rankMusicReleaseCandidates(
  candidates: readonly ProviderCandidate[],
  query: MusicAlbumQuery,
): ScoredReleaseCandidate[] {
  const albumTokens = tokensOf(query.album);
  const artistTokens = tokensOf(query.artist);
  const scored: ScoredReleaseCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate.kind !== "release") continue;
    const nameTokens = tokensOf(candidate.name);
    const titleMatch =
      albumTokens.length > 0 &&
      (containsAll(nameTokens, albumTokens) || containsAll(albumTokens, nameTokens));
    const candidateArtistTokens = tokensOf(candidate.artist);
    const artistMatch = artistTokens.length === 0 || overlapCount(artistTokens, candidateArtistTokens) > 0;
    if (!titleMatch || !artistMatch) continue;
    const candidateYear = candidate.date?.value === undefined ? null : yearOf(candidate.date.value);
    let score = 0;
    if (foldKey(candidate.name) === foldKey(query.album ?? "")) score += 4;
    else if (titleMatch) score += 2;
    if (artistTokens.length > 0 && foldKey(candidate.artist ?? "") === foldKey(query.artist ?? "")) score += 3;
    else if (artistMatch) score += 1;
    if (query.year !== null && candidateYear !== null) score += candidateYear === query.year ? 3 : -1;
    score += Math.round((candidate.confidence ?? 0) * 2);
    scored.push({ candidate, titleMatch, artistMatch, score });
  }
  return scored.sort((left, right) => right.score - left.score || left.candidate.providerId.localeCompare(right.candidate.providerId));
}

/** Score a looked-up release against the files on disk, used to break search ties. */
export function scoreReleaseMetadata(metadata: MusicBrainzReleaseMetadata, query: MusicAlbumQuery): number {
  let score = 0;
  const albumTokens = tokensOf(query.album);
  const titleTokens = tokensOf(metadata.title);
  if (foldKey(metadata.title) === foldKey(query.album ?? "")) score += 5;
  else if (containsAll(titleTokens, albumTokens) || containsAll(albumTokens, titleTokens)) score += 2;
  const artistTokens = tokensOf(query.artist);
  if (artistTokens.length > 0) {
    const metadataArtistTokens = tokensOf(metadata.albumArtist);
    if (foldKey(metadata.albumArtist) === foldKey(query.artist ?? "")) score += 4;
    else if (overlapCount(artistTokens, metadataArtistTokens) > 0) score += 1;
  }
  if (query.year !== null && metadata.year !== null) score += metadata.year === query.year ? 3 : -1;
  if (query.trackCount > 0) {
    const diff = Math.abs(metadata.trackCount - query.trackCount);
    score += diff === 0 ? 4 : diff === 1 ? 2 : 0;
  }
  return score;
}

function normalizeTitle(value: string | null): string {
  return foldKey(value ?? "");
}

/**
 * Match release tracks to files without inventing a mapping. Pass 1 trusts the
 * file's disc/track tags, pass 2 matches exact normalised titles, and pass 3
 * pairs remaining files by unique nearest duration (within 3 s). Any file left
 * unmatched makes the result ambiguous for review.
 */
export function matchReleaseTracks(
  metadata: MusicBrainzReleaseMetadata,
  files: readonly MusicFileTagFacts[],
): TrackMatchResult {
  const matched: (MusicBrainzTrack | null)[] = files.map(() => null);
  const usedTracks = new Set<number>();

  const metadataTitles = metadata.tracks.map((track) => normalizeTitle(track.title));
  const albumTitle = normalizeTitle(metadata.title);
  const releaseArtist = normalizeTitle(metadata.albumArtist);
  const titleMatchesRelease = (title: string): boolean =>
    title.length > 0 && metadataTitles.includes(title);
  const anyFileTitleMatchesRelease = files.some((file) => titleMatchesRelease(normalizeTitle(file.title)));
  const fileAgreesWithRelease = (file: MusicFileTagFacts): boolean => {
    if (file.releaseId !== null && file.releaseId.toLowerCase() === metadata.releaseId.toLowerCase()) {
      return true;
    }
    const album = normalizeTitle(file.album);
    if (album.length > 0 && album !== albumTitle) return false;
    const artist = normalizeTitle(file.albumArtist ?? file.artist);
    if (artist.length > 0 && releaseArtist.length > 0 && artist !== releaseArtist) return false;
    return (album.length > 0 && album === albumTitle) ||
      (artist.length > 0 && releaseArtist.length > 0 && artist === releaseArtist);
  };

  // Pass 1: explicit disc/track tags. The number is trusted directly when the
  // title agrees (or is absent); a custom title is accepted only when the file
  // or another file on the album corroborates the release; a title that names
  // a different release track is left to pass 2 so a stale number cannot
  // overwrite the wrong song.
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index] as MusicFileTagFacts;
    if (file.track === null) continue;
    const disc = metadata.discCount > 1 ? file.disc : 1;
    if (disc === null) continue;
    const foundIndex = metadata.tracks.findIndex(
      (track, trackIndex) =>
        !usedTracks.has(trackIndex) && track.disc === disc && track.track === file.track,
    );
    if (foundIndex === -1) continue;
    const track = metadata.tracks[foundIndex] as MusicBrainzTrack;
    const wantedTitle = normalizeTitle(file.title);
    if (wantedTitle.length > 0) {
      const trackTitle = normalizeTitle(track.title);
      if (trackTitle !== wantedTitle) {
        const namesAnotherTrack = metadataTitles.some(
          (title) => title === wantedTitle && title !== trackTitle,
        );
        const corroborated = fileAgreesWithRelease(file) || anyFileTitleMatchesRelease;
        if (namesAnotherTrack || !corroborated) continue;
      }
    }
    matched[index] = track;
    usedTracks.add(foundIndex);
  }

  // Pass 2: exact normalised title for files with missing or mismatched numbers.
  for (let index = 0; index < files.length; index += 1) {
    if (matched[index] !== null) continue;
    const file = files[index] as MusicFileTagFacts;
    const wanted = normalizeTitle(file.title);
    if (wanted.length === 0) continue;
    const candidates = metadata.tracks
      .map((track, trackIndex) => ({ track, trackIndex }))
      .filter(({ track, trackIndex }) => !usedTracks.has(trackIndex) && normalizeTitle(track.title) === wanted);
    if (candidates.length === 1) {
      const only = candidates[0] as { track: MusicBrainzTrack; trackIndex: number };
      matched[index] = only.track;
      usedTracks.add(only.trackIndex);
    }
  }

  // Pass 3: unique mutual nearest duration among what remains.
  const remainingFiles = files
    .map((file, index) => ({ file, index }))
    .filter(({ index }) => matched[index] === null && files[index]?.durationMs !== null);
  const remainingTracks = metadata.tracks
    .map((track, trackIndex) => ({ track, trackIndex }))
    .filter(({ trackIndex }) => !usedTracks.has(trackIndex));
  if (remainingFiles.length > 0 && remainingFiles.length === remainingTracks.length) {
    const bestForFile = new Map<number, { trackIndex: number; diff: number }>();
    const bestForTrack = new Map<number, { fileIndex: number; diff: number }>();
    for (const { file, index } of remainingFiles) {
      const duration = file.durationMs as number;
      let best: { trackIndex: number; diff: number } | null = null;
      let tie = false;
      for (const { track, trackIndex } of remainingTracks) {
        if (track.lengthMs === null) continue;
        const diff = Math.abs(track.lengthMs - duration);
        if (diff > 3000) continue;
        if (best === null || diff < best.diff) {
          best = { trackIndex, diff };
          tie = false;
        } else if (diff === best.diff) {
          tie = true;
        }
      }
      if (best !== null && !tie) bestForFile.set(index, best);
    }
    for (const { trackIndex } of remainingTracks) {
      let best: { fileIndex: number; diff: number } | null = null;
      let tie = false;
      for (const { file, index } of remainingFiles) {
        const duration = file.durationMs as number;
        const track = metadata.tracks[trackIndex] as MusicBrainzTrack;
        if (track.lengthMs === null) continue;
        const diff = Math.abs(track.lengthMs - duration);
        if (diff > 3000) continue;
        if (best === null || diff < best.diff) {
          best = { fileIndex: index, diff };
          tie = false;
        } else if (diff === best.diff) {
          tie = true;
        }
      }
      if (best !== null && !tie) bestForTrack.set(trackIndex, best);
    }
    for (const [fileIndex, best] of bestForFile) {
      const reverse = bestForTrack.get(best.trackIndex);
      if (reverse === undefined || reverse.fileIndex !== fileIndex) continue;
      matched[fileIndex] = metadata.tracks[best.trackIndex] as MusicBrainzTrack;
      usedTracks.add(best.trackIndex);
    }
  }

  const unmatchedFiles = matched
    .map((track, index) => (track === null ? index : -1))
    .filter((index) => index !== -1);
  return {
    matched,
    unmatchedFiles,
    unmatchedTracks: metadata.tracks.length - usedTracks.size,
    ambiguous: unmatchedFiles.length > 0,
    reason:
      unmatchedFiles.length === 0
        ? null
        : `${unmatchedFiles.length} file(s) could not be matched unambiguously to a release track`,
  };
}

export function musicTagFieldsOf(settings: {
  readonly basic: boolean;
  readonly ids: boolean;
  readonly release_details: boolean;
}): MusicMetadataTagFields {
  return {
    basic: settings.basic,
    ids: settings.ids,
    release_details: settings.release_details,
  };
}

/** Build the canonical tag map for one matched track. */
export function buildCanonicalMusicTags(
  metadata: MusicBrainzReleaseMetadata,
  track: MusicBrainzTrack,
  fields: MusicMetadataTagFields,
): Record<string, string> {
  const values: Record<string, string> = {};
  const put = (key: string, value: string | null | undefined): void => {
    if (value === null || value === undefined) return;
    const text = value.trim();
    if (text.length > 0) values[key] = text;
  };
  if (fields.basic) {
    put("TITLE", track.title);
    put("ARTIST", track.artist ?? metadata.artist);
    put("ALBUMARTIST", metadata.albumArtist);
    put("ALBUM", metadata.title);
    put("TRACKNUMBER", String(track.track));
    put("TRACKTOTAL", String(metadata.trackCount));
    put("DISCNUMBER", String(track.disc));
    put("DISCTOTAL", String(metadata.discCount));
    put("DATE", metadata.date);
    put("GENRE", metadata.genres[0]);
    put("COMPOSER", track.composer);
  }
  if (fields.ids) {
    put("MUSICBRAINZ_ALBUMID", metadata.releaseId);
    put("MUSICBRAINZ_RELEASEGROUPID", metadata.releaseGroupId);
    put("MUSICBRAINZ_ARTISTID", metadata.artistId);
    put("MUSICBRAINZ_ALBUMARTISTID", metadata.albumArtistId);
    put("MUSICBRAINZ_TRACKID", track.trackId);
    put("MUSICBRAINZ_RECORDINGID", track.recordingId);
  }
  if (fields.release_details) {
    put("LABEL", metadata.label);
    put("CATALOGNUMBER", metadata.catalogNumber);
    put("BARCODE", metadata.barcode);
    put("RELEASECOUNTRY", metadata.country);
    put("ORIGINALDATE", metadata.firstReleaseDate);
    put("MEDIA", metadata.mediaFormat);
    put("MUSICBRAINZ_ALBUMSTATUS", metadata.status);
    put("MUSICBRAINZ_ALBUMTYPE", metadata.releaseGroupPrimaryType);
    put("RELEASETYPE", metadata.releaseType);
    put("ISRC", track.isrcs[0]);
  }
  return values;
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Kodi/Jellyfin album.nfo, one `<album>` element with the release's tracks. */
export function buildAlbumNfo(metadata: MusicBrainzReleaseMetadata): string {
  const lines: string[] = ["<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>", "<album>"];
  const add = (tag: string, value: string | number | null | undefined): void => {
    if (value === null || value === undefined || String(value).trim().length === 0) return;
    lines.push(`  <${tag}>${xmlEscape(String(value))}</${tag}>`);
  };
  add("title", metadata.title);
  add("originaltitle", metadata.releaseGroupTitle);
  add("artist", metadata.artist);
  add("albumartist", metadata.albumArtist);
  add("year", metadata.year);
  add("releasedate", metadata.date);
  add("genre", metadata.genres.join(" / "));
  add("label", metadata.label);
  add("catalognumber", metadata.catalogNumber);
  add("barcode", metadata.barcode);
  add("type", metadata.releaseType);
  add("status", metadata.status);
  add("country", metadata.country);
  add("musicbrainzalbumid", metadata.releaseId);
  add("musicbrainzreleasegroupid", metadata.releaseGroupId);
  add("musicbrainzartistid", metadata.artistId);
  lines.push("  <tracks>");
  for (const track of metadata.tracks) {
    lines.push("    <track>");
    lines.push(`      <disc>${track.disc}</disc>`);
    lines.push(`      <position>${track.track}</position>`);
    lines.push(`      <title>${xmlEscape(track.title)}</title>`);
    if (track.lengthMs !== null) {
      lines.push(`      <duration>${Math.round(track.lengthMs / 1000)}</duration>`);
    }
    if (track.artist !== null) lines.push(`      <artist>${xmlEscape(track.artist)}</artist>`);
    if (track.trackId !== null) lines.push(`      <musicbrainztrackid>${xmlEscape(track.trackId)}</musicbrainztrackid>`);
    if (track.recordingId !== null) {
      lines.push(`      <musicbrainzrecordingid>${xmlEscape(track.recordingId)}</musicbrainzrecordingid>`);
    }
    lines.push("    </track>");
  }
  lines.push("  </tracks>");
  lines.push("</album>");
  return `${lines.join("\n")}\n`;
}

/** Machine-readable album.json next to album.nfo. */
export function buildAlbumJson(metadata: MusicBrainzReleaseMetadata): string {
  const payload = {
    schema: "freebootarr.music.album.v1",
    provider: "musicbrainz",
    releaseId: metadata.releaseId,
    releaseGroupId: metadata.releaseGroupId,
    title: metadata.title,
    releaseGroupTitle: metadata.releaseGroupTitle,
    artist: metadata.artist,
    artistId: metadata.artistId,
    albumArtist: metadata.albumArtist,
    albumArtistId: metadata.albumArtistId,
    date: metadata.date,
    year: metadata.year,
    firstReleaseDate: metadata.firstReleaseDate,
    country: metadata.country,
    status: metadata.status,
    type: metadata.releaseType,
    genres: [...metadata.genres],
    label: metadata.label,
    catalogNumber: metadata.catalogNumber,
    barcode: metadata.barcode,
    mediaFormat: metadata.mediaFormat,
    discCount: metadata.discCount,
    trackCount: metadata.trackCount,
    tracks: metadata.tracks.map((track) => ({
      disc: track.disc,
      track: track.track,
      title: track.title,
      durationMs: track.lengthMs,
      artist: track.artist,
      trackId: track.trackId,
      recordingId: track.recordingId,
      isrcs: [...track.isrcs],
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function isMusicBrainzReleaseId(value: string): boolean {
  return UUID.test(value);
}

export function yearOfDate(value: string | null): number | null {
  return yearOf(parseDate(value));
}
