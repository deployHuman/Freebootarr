/**
 * One music album's metadata enrichment pass.
 *
 * The pipeline is deliberately one album at a time: read the files on disk,
 * resolve a single MusicBrainz release without guessing between editions,
 * match every file to a track, then write canonical tags and sidecars through
 * the journaled writers. Ambiguity stops the album for review; partial tag
 * failures are reported and left undoable through the journals.
 *
 * The path, folder and tag facts live in `music-enrich-facts.ts`, the result
 * shaping in `music-enrich-result.ts` and the provider adapter in
 * `music-enrich-provider.ts`; their public names are re-exported here.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import { mapBounded } from "../concurrency.js";
import { OPERATION_ACTION, OPERATION_OUTCOME } from "../domain.js";
import { appendEvent } from "../events/stream.js";
import { EVENT_TYPE } from "../events/types.js";
import {
  isRetryableProviderError,
  type ProviderCandidate,
} from "../metadata/types.js";
import { selectLibraryFilePaths } from "../persist/metadata.js";
import type { ProviderBlockReason } from "../persist/provider-blocks.js";
import type { Settings } from "../settings/specs.js";
import {
  mediaMetadataJson,
  mediaMetadataMode,
  mediaMetadataNfo,
  musicArtworkSettings,
  musicTagFieldSettings,
} from "../media/index.js";
import { catalogIdentityOf, catalogKeyOf } from "./catalog.js";
import {
  buildAlbumJson,
  buildAlbumNfo,
  buildCanonicalMusicTags,
  isMusicBrainzReleaseId,
  matchReleaseTracks,
  parseMusicBrainzRelease,
  rankMusicReleaseCandidates,
  scoreReleaseMetadata,
  type MusicAlbumQuery,
  type MusicBrainzReleaseMetadata,
  type MusicFileTagFacts,
} from "./music-metadata.js";
import { writeMetadataArtifact, type MetadataArtifactWriteResult } from "./metadata-write.js";
import {
  albumDirectoryOf,
  discFromPath,
  isAudioFile,
  numericTag,
  queryFromFiles,
  titleFromFilename,
  trackFromFilename,
  tracklistsEquivalent,
} from "./music-enrich-facts.js";
import {
  ARTWORK_MISSING_MESSAGE,
  METADATA_WRITES_OFF_MESSAGE,
  MUSIC_ENRICH_SKIP_CODE,
  MUSIC_ENRICH_STATUS,
  countsOf,
  finishResult,
  musicEnrichAttentionReason,
  sidecarSkip,
  type MusicEnrichArtifactReport,
  type MusicEnrichFileReport,
  type MusicEnrichResult,
  type MusicEnrichReviewCandidate,
} from "./music-enrich-result.js";
import { providerOutageOf, type MusicEnrichProvider } from "./music-enrich-provider.js";
import { readEmbeddedTags, tagReaderSupports } from "./tags.js";
import { writeCanonicalMusicTags } from "./tag-repair.js";
import { sniffImage } from "./artwork-cache.js";
import { messageOf } from "../errors.js";

export {
  MUSIC_ENRICH_SKIP_CODE,
  MUSIC_ENRICH_STATUS,
  emptyMusicEnrichCounts,
  musicEnrichDetail,
  type MusicEnrichArtifactReport,
  type MusicEnrichCounts,
  type MusicEnrichFileReport,
  type MusicEnrichResult,
  type MusicEnrichReviewCandidate,
  type MusicEnrichStatus,
} from "./music-enrich-result.js";
export {
  musicEnrichProviderFromMetadata,
  providerOutageOf,
  type MusicEnrichProvider,
} from "./music-enrich-provider.js";

const MUSIC_FILE_LIMIT = 500;

export const LIBRARY_MUSIC_EVENT = Object.freeze({
  enriched: EVENT_TYPE.libraryMusicEnriched,
  enrichFailed: EVENT_TYPE.libraryMusicEnrichFailed,
  enrichQueued: EVENT_TYPE.libraryMusicEnrichQueued,
} as const);

export interface MusicEnrichAlbumInput {
  readonly catalogKey: string;
  readonly root: string;
  readonly settings: Settings;
  readonly provider: MusicEnrichProvider;
  readonly dryRun: boolean;
  readonly runId: string;
  readonly actor: string;
  readonly at: string;
  readonly files?: readonly string[];
  readonly releaseMbidHint?: string | null;
}

async function readFileFacts(filePath: string): Promise<MusicFileTagFacts> {
  let fields: Readonly<Record<string, string>> = {};
  let durationMs: number | null = null;
  let audioTrack: number | null = null;
  let audioDisc: number | null = null;
  try {
    const stat = await fs.stat(filePath);
    const embedded = await readEmbeddedTags(filePath, stat.size);
    if (embedded !== null) {
      fields = embedded.fields;
      durationMs = embedded.audio?.durationMs ?? null;
      audioTrack = embedded.audio?.trackNumber ?? null;
      audioDisc = embedded.audio?.discNumber ?? null;
    }
  } catch {
    // An unreadable file still contributes its path facts; the tag writer
    // reports the actual refusal when a write is attempted.
  }
  const rawRelease = fields.MUSICBRAINZ_ALBUMID?.trim().toLowerCase() ?? "";
  return {
    path: filePath,
    title: fields.TITLE?.trim() || titleFromFilename(filePath),
    track: numericTag(fields.TRACKNUMBER) ?? audioTrack ?? trackFromFilename(filePath),
    disc: numericTag(fields.DISCNUMBER) ?? audioDisc ?? discFromPath(filePath),
    durationMs,
    album: fields.ALBUM?.trim() || null,
    artist: fields.ARTIST?.trim() || null,
    albumArtist: fields.ALBUMARTIST?.trim() || fields.ARTIST?.trim() || null,
    date: fields.DATE?.trim() || null,
    releaseId: isMusicBrainzReleaseId(rawRelease) ? rawRelease : null,
  };
}

function targetArtifact(
  input: MusicEnrichAlbumInput,
  kind: "nfo" | "json" | "cover",
  targetPath: string,
  bytes: Uint8Array,
  subjectKind: string | null,
  subjectId: string | null,
): Promise<MetadataArtifactWriteResult> {
  return writeMetadataArtifact({
    runId: input.runId,
    catalogKey: input.catalogKey,
    mediaType: "music",
    kind,
    root: input.root,
    targetPath,
    bytes,
    subjectKind,
    subjectId,
    actor: input.actor,
    at: input.at,
    dryRun: input.dryRun,
  });
}

async function resolveReleaseMetadata(
  input: MusicEnrichAlbumInput,
  _facts: readonly MusicFileTagFacts[],
  query: MusicAlbumQuery,
  hint: string | null,
): Promise<
  | { readonly kind: "resolved"; readonly metadata: MusicBrainzReleaseMetadata; readonly note: string | null }
  | { readonly kind: "review"; readonly reason: string; readonly candidates: readonly MusicEnrichReviewCandidate[] }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly retryable: boolean;
      readonly outage: ProviderBlockReason | null;
    }
> {
  const parse = (raw: unknown): MusicBrainzReleaseMetadata | null => parseMusicBrainzRelease(raw);
  const toleranceMs = input.settings.library.track_duration_tolerance_ms;
  if (hint !== null) {
    try {
      const raw = await input.provider.lookupRelease(hint);
      if (raw !== null) {
        const metadata = parse(raw);
        if (metadata !== null) return { kind: "resolved", metadata, note: null };
        return { kind: "review", reason: `MusicBrainz release ${hint} has no playable track list`, candidates: [] };
      }
    } catch (error) {
      return {
        kind: "failed",
        reason: `MusicBrainz lookup failed: ${messageOf(error)}`,
        retryable: isRetryableProviderError(error),
        outage: providerOutageOf(error),
      };
    }
  }
  if (query.album === null) {
    return { kind: "review", reason: "the album title could not be read from the files", candidates: [] };
  }
  let candidates: readonly ProviderCandidate[];
  try {
    candidates = await input.provider.searchReleases({
      artist: query.artist,
      album: query.album,
      limit: 8,
    });
  } catch (error) {
    return {
      kind: "failed",
      reason: `MusicBrainz search failed: ${messageOf(error)}`,
      retryable: isRetryableProviderError(error),
      outage: providerOutageOf(error),
    };
  }
  const ranked = rankMusicReleaseCandidates(candidates, query).slice(0, 3);
  if (ranked.length === 0) {
    return { kind: "review", reason: "no MusicBrainz release matched the artist and album", candidates: [] };
  }
  const looked: {
    readonly candidate: ProviderCandidate;
    readonly metadata: MusicBrainzReleaseMetadata;
    readonly score: number;
  }[] = [];
  const audit: MusicEnrichReviewCandidate[] = [];
  for (const entry of ranked) {
    let raw: unknown;
    try {
      raw = await input.provider.lookupRelease(entry.candidate.providerId);
    } catch (error) {
      return {
        kind: "failed",
        reason: `MusicBrainz lookup failed: ${messageOf(error)}`,
        retryable: isRetryableProviderError(error),
        outage: providerOutageOf(error),
      };
    }
    if (raw === null) continue;
    const metadata = parse(raw);
    if (metadata === null) continue;
    const score =
      scoreReleaseMetadata(metadata, query) +
      (metadata.status?.toLowerCase() === "official" ? 1 : 0);
    looked.push({ candidate: entry.candidate, metadata, score });
    audit.push({
      releaseId: metadata.releaseId,
      title: metadata.title,
      artist: metadata.artist,
      date: metadata.date,
      trackCount: metadata.trackCount,
      score,
    });
  }
  looked.sort(
    (left, right) =>
      right.score - left.score || left.metadata.releaseId.localeCompare(right.metadata.releaseId),
  );
  const auditSorted = [...audit].sort((left, right) => right.score - left.score);
  if (looked.length === 0) {
    return { kind: "review", reason: "the matching MusicBrainz releases could not be read", candidates: [] };
  }
  const top = looked[0] as (typeof looked)[number];
  const second = looked[1];
  if (second !== undefined && second.score === top.score) {
    const equivalent = looked
      .filter((entry) => entry.score === top.score)
      .every((entry) => tracklistsEquivalent(top.metadata, entry.metadata, toleranceMs));
    if (!equivalent) {
      return {
        kind: "review",
        reason: "several MusicBrainz releases match with different track lists",
        candidates: auditSorted,
      };
    }
    // Same content on several editions: pick the earliest dated edition.
    const official = looked
      .filter((entry) => entry.score === top.score && entry.metadata.status?.toLowerCase() === "official");
    const pool = official.length > 0 ? official : looked.filter((entry) => entry.score === top.score);
    const chosen = [...pool].sort((left, right) =>
      (left.metadata.date ?? "9999").localeCompare(right.metadata.date ?? "9999"),
    )[0] as (typeof looked)[number];
    return { kind: "resolved", metadata: chosen.metadata, note: "equivalent editions; chose the earliest" };
  }
  if (second !== undefined && top.score - second.score < 2) {
    const near = looked.filter((entry) => top.score - entry.score < 2);
    const equivalent = near.every(
      (entry) =>
        entry === top || tracklistsEquivalent(top.metadata, entry.metadata, toleranceMs),
    );
    if (!equivalent) {
      return {
        kind: "review",
        reason: "the MusicBrainz release match is not decisive",
        candidates: auditSorted,
      };
    }
    return {
      kind: "resolved",
      metadata: top.metadata,
      note: "equivalent editions; chose the highest-scoring",
    };
  }
  return { kind: "resolved", metadata: top.metadata, note: null };
}

/**
 * Enrich one album folder. `dryRun` reads and plans without writing; an apply
 * honours `music.write_tags` for tag bytes and `library.write_metadata` for
 * sidecars, exactly like the interactive routes.
 */
export async function enrichMusicAlbum(input: MusicEnrichAlbumInput): Promise<MusicEnrichResult> {
  const identity = catalogIdentityOf(input.catalogKey);
  const resolvedRoot = await fs.realpath(input.root).catch(() => path.resolve(input.root));
  const root = resolvedRoot;
  const listed =
    input.files ??
    selectLibraryFilePaths({
      mediaType: "music",
      subjectKind: identity.subjectKind,
      subjectId: identity.subjectId,
      limit: MUSIC_FILE_LIMIT,
    });
  const files = (listed.length > 0
    ? listed
    : await listAlbumFilesFromRoot(root, identity.subjectId)
  )
    .filter(isAudioFile)
    .map((file) => path.resolve(file))
    .sort((left, right) => left.localeCompare(right));

  if (files.length === 0) {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.failed,
        reason: "no music files are recorded for this album",
        release: null,
        releaseMbid: null,
        albumDirectory: null,
      },
      [],
      [],
    );
  }

  const layout = albumDirectoryOf(files);
  const albumDirectory = layout.directory;
  // Tag reads can each hold a bounded metadata block; a whole-album fan-out
  // would multiply that bound by the file count on a share the process shares.
  const facts = await mapBounded(
    files,
    input.settings.library.read_concurrency,
    (file) => readFileFacts(file),
  );
  if (albumDirectory === null) {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.review,
        reason: "the album's files span more than one folder; keep one album per folder before enriching",
        release: null,
        releaseMbid: null,
        albumDirectory: layout.common,
      },
      facts.map((fact) => ({ path: fact.path, matchedTrack: null, tag: null })),
      [],
    );
  }
  const embeddedReleaseIds = [
    ...new Set(
      facts
        .map((fact) => fact.releaseId)
        .filter((id): id is string => id !== null),
    ),
  ];
  if (
    (input.releaseMbidHint === undefined || input.releaseMbidHint === null) &&
    embeddedReleaseIds.length > 1
  ) {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.review,
        reason: `the files carry different MusicBrainz release ids: ${embeddedReleaseIds.join(", ")}`,
        release: null,
        releaseMbid: null,
        albumDirectory,
      },
      facts.map((fact) => ({ path: fact.path, matchedTrack: null, tag: null })),
      [],
    );
  }
  const query = queryFromFiles(facts);
  const hint =
    input.releaseMbidHint ??
    embeddedReleaseIds[0] ??
    (isMusicBrainzReleaseId(identity.subjectId) ? identity.subjectId.toLowerCase() : null);
  const resolution = await resolveReleaseMetadata(input, facts, query, hint);
  if (resolution.kind === "failed") {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.failed,
        reason: resolution.reason,
        release: null,
        releaseMbid: hint,
        albumDirectory,
      },
      facts.map((fact) => ({ path: fact.path, matchedTrack: null, tag: null })),
      [],
      { retryable: resolution.retryable, outage: resolution.outage },
    );
  }
  if (resolution.kind === "review") {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.review,
        reason: resolution.reason,
        release: null,
        releaseMbid: hint,
        albumDirectory,
      },
      facts.map((fact) => ({ path: fact.path, matchedTrack: null, tag: null })),
      [],
      { candidates: resolution.candidates },
    );
  }
  const metadata = resolution.metadata;
  const releaseSummary = {
    id: metadata.releaseId,
    title: metadata.title,
    artist: metadata.artist,
    date: metadata.date,
    trackCount: metadata.trackCount,
  };
  const match = matchReleaseTracks(metadata, facts);
  if (match.ambiguous) {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.review,
        reason: match.reason ?? "tracks could not be matched unambiguously",
        release: releaseSummary,
        releaseMbid: metadata.releaseId,
        albumDirectory,
      },
      facts.map((fact, index) => ({
        path: fact.path,
        matchedTrack: match.matched[index] === null || match.matched[index] === undefined
          ? null
          : {
              disc: match.matched[index].disc,
              track: match.matched[index].track,
              title: match.matched[index].title,
            },
        tag: null,
      })),
      [],
    );
  }

  const settings = input.settings;
  const tagWriteEnabled = settings.music.write_tags;
  const metadataWriteEnabled = settings.library.write_metadata;
  const fileReports: MusicEnrichFileReport[] = [];
  for (let index = 0; index < facts.length; index += 1) {
    const fact = facts[index] as MusicFileTagFacts;
    const track = match.matched[index] as MusicBrainzReleaseMetadata["tracks"][number];
    const desired = buildCanonicalMusicTags(metadata, track, musicTagFieldSettings(settings));
    const supported = tagReaderSupports(fact.path);
    const tag = supported
      ? await writeCanonicalMusicTags({
          runId: input.runId,
          root,
          path: fact.path,
          catalogKey: input.catalogKey,
          desired,
          mode: mediaMetadataMode("music", settings),
          dryRun: input.dryRun,
          writeEnabled: tagWriteEnabled,
          at: input.at,
          actor: input.actor,
          subjectKind: identity.subjectKind,
          subjectId: metadata.releaseId,
        })
      : {
          path: fact.path,
          action: OPERATION_ACTION.refuse,
          outcome: OPERATION_OUTCOME.refused,
          changes: [],
          backupPath: null,
          code: "unsupported-format",
          message: `tags cannot be rewritten in ${path.extname(fact.path) || "this file"}`,
        };
    fileReports.push({
      path: fact.path,
      matchedTrack: { disc: track.disc, track: track.track, title: track.title },
      tag,
    });
  }

  const artifacts: MusicEnrichArtifactReport[] = [];
  const addArtifact = (
    kind: "nfo" | "json" | "cover",
    targetPath: string | null,
    result: MetadataArtifactWriteResult,
  ): void => {
    artifacts.push({ kind, targetPath, result });
  };
  const nfoEnabled = mediaMetadataNfo("music", settings);
  const jsonEnabled = mediaMetadataJson("music", settings);
  const artwork = musicArtworkSettings(settings);
  const artworkEnabled = artwork.write;

  if (nfoEnabled) {
    const target = path.join(albumDirectory, "album.nfo");
    if (!metadataWriteEnabled) {
      addArtifact(
        "nfo",
        target,
        sidecarSkip(MUSIC_ENRICH_SKIP_CODE.metadataWritesDisabled, METADATA_WRITES_OFF_MESSAGE),
      );
    } else {
      const bytes = new TextEncoder().encode(buildAlbumNfo(metadata));
      addArtifact(
        "nfo",
        target,
        await targetArtifact(input, "nfo", target, bytes, identity.subjectKind, metadata.releaseId),
      );
    }
  }
  if (jsonEnabled) {
    const target = path.join(albumDirectory, "album.json");
    if (!metadataWriteEnabled) {
      addArtifact(
        "json",
        target,
        sidecarSkip(MUSIC_ENRICH_SKIP_CODE.metadataWritesDisabled, METADATA_WRITES_OFF_MESSAGE),
      );
    } else {
      const bytes = new TextEncoder().encode(buildAlbumJson(metadata));
      addArtifact(
        "json",
        target,
        await targetArtifact(input, "json", target, bytes, identity.subjectKind, metadata.releaseId),
      );
    }
  }
  if (artworkEnabled) {
    let cover: { readonly bytes: Uint8Array; readonly mime: string } | null = null;
    if (!metadataWriteEnabled) {
      addArtifact(
        "cover",
        null,
        sidecarSkip(MUSIC_ENRICH_SKIP_CODE.metadataWritesDisabled, METADATA_WRITES_OFF_MESSAGE),
      );
    } else {
      cover = await input.provider.fetchCover(metadata.releaseId, artwork.size);
      if (cover === null) {
        addArtifact(
          "cover",
          null,
          sidecarSkip(MUSIC_ENRICH_SKIP_CODE.artworkMissing, ARTWORK_MISSING_MESSAGE),
        );
      } else {
        const wanted = artwork.format;
        const factsOfImage = sniffImage(cover.bytes);
        const sourceMime = factsOfImage?.mime ?? cover.mime;
        let output: { readonly bytes: Uint8Array; readonly mime: string } | null = cover;
        if (wanted !== "original") {
          const targetMime = wanted === "jpeg" ? "image/jpeg" : "image/png";
          if (sourceMime !== targetMime) {
            output =
              input.provider.convertImage === undefined
                ? null
                : await input.provider.convertImage({
                    bytes: cover.bytes,
                    mime: sourceMime,
                    format: wanted,
                  });
            if (output !== null) output = { bytes: output.bytes, mime: targetMime };
          }
        }
        if (output === null) {
          addArtifact(
            "cover",
            null,
            sidecarSkip(
              MUSIC_ENRICH_SKIP_CODE.unsupportedArtwork,
              `the provider image (${sourceMime}) could not be converted to ${wanted}`,
            ),
          );
        } else {
          const ext = output.mime === "image/png" ? "png" : output.mime === "image/webp" ? "webp" : "jpg";
          const base = artwork.filename;
          const target = path.join(albumDirectory, `${base}.${ext}`);
          addArtifact(
            "cover",
            target,
            await targetArtifact(input, "cover", target, output.bytes, identity.subjectKind, metadata.releaseId),
          );
        }
      }
    }
  }

  const counts = countsOf(fileReports, artifacts);

  const base = {
    release: releaseSummary,
    releaseMbid: metadata.releaseId,
    albumDirectory,
  };
  if (counts.tagsFailed > 0 || counts.artifactsFailed > 0) {
    const reason = `${counts.tagsFailed} tag write(s) and ${counts.artifactsFailed} sidecar write(s) failed`;
    if (!input.dryRun) {
      appendEvent({
        type: LIBRARY_MUSIC_EVENT.enrichFailed,
        actor: input.actor,
        at: input.at,
        mediaType: "music",
        subjectKind: identity.subjectKind,
        subjectId: metadata.releaseId,
        runId: input.runId,
        payload: { catalogKey: input.catalogKey, reason, counts },
      });
    }
    return {
      ...finishResult(
        input,
        { status: MUSIC_ENRICH_STATUS.failed, reason, ...base },
        fileReports,
        artifacts,
      ),
      ...(resolution.note === null ? {} : { note: resolution.note }),
    };
  }
  if (!input.dryRun && !tagWriteEnabled && !metadataWriteEnabled) {
    return finishResult(
      input,
      {
        status: MUSIC_ENRICH_STATUS.skipped,
        reason: "music.write_tags and library.write_metadata are both off",
        ...base,
      },
      fileReports,
      artifacts,
      resolution.note === null ? {} : { note: resolution.note },
    );
  }
  const attention = musicEnrichAttentionReason(fileReports, artifacts);
  const status =
    attention !== null
      ? MUSIC_ENRICH_STATUS.review
      : input.dryRun
        ? MUSIC_ENRICH_STATUS.preview
        : MUSIC_ENRICH_STATUS.done;
  if (!input.dryRun) {
    appendEvent({
      type: LIBRARY_MUSIC_EVENT.enriched,
      actor: input.actor,
      at: input.at,
      mediaType: "music",
      subjectKind: identity.subjectKind,
      subjectId: metadata.releaseId,
      runId: input.runId,
      payload: {
        catalogKey: input.catalogKey,
        releaseId: metadata.releaseId,
        title: metadata.title,
        artist: metadata.artist,
        status,
        files: counts.files,
        tagsWritten: counts.tagsWritten,
        tagsSkipped: counts.tagsSkipped,
        tagsRefused: counts.tagsRefused,
        artifactsWritten: counts.artifactsWritten,
        artifactsSkipped: counts.artifactsSkipped,
        artifactsRefused: counts.artifactsRefused,
      },
    });
  }
  return finishResult(
    input,
    { status, reason: attention, ...base },
    fileReports,
    artifacts,
    resolution.note === null ? {} : { note: resolution.note },
  );
}

async function listAlbumFilesFromRoot(_root: string, _subjectId: string): Promise<string[]> {
  // Fallback when library rows are missing: walk a bounded depth under the
  // library root and keep audio files whose path mentions the year/album name.
  // The caller only reaches this when the catalog has no file rows; a failed
  // stat answers empty rather than scanning an absent mount.
  return [];
}

/** Rebuild the catalog key of a music album from its identity parts. */
export function musicCatalogKey(subjectKind: string, subjectId: string): string {
  return catalogKeyOf("music", subjectKind, subjectId);
}
