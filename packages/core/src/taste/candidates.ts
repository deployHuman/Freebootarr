/**
 * Favourite-derived taste candidates.
 *
 * The media server already knows which tracks, albums, artists, films and
 * series a person hearted. This module turns those facts into *suggestions*:
 * one candidate per subject, with the items that produced it. It never writes
 * a taste itself. The person accepts or rejects a candidate; accepting a music
 * artist also reaches `taste_artists`, while a film or series records the
 * accepted like for a future media-specific taste model to consume.
 *
 * The mapping is deliberately conservative:
 *
 * - A track points at its album artist; a compilation's "Various Artists" is
 *   not an artist to seed, so the track artist is used instead.
 * - An album points at its album artist; an artist favourite points at itself.
 * - A movie is identified by TMDb and then IMDb; a series by TMDb, TVDB and then
 *   IMDb. Which provider names a subject is decided here, not in the adapter.
 * - A missing provider id is an unresolved observation, not a name guess. The
 *   inbox can show the name and ask for a manual resolve, but a name is not
 *   identity.
 *
 * Sync is idempotent. A repeated read refreshes the evidence and the display
 * facts; it does not create a second candidate. A rejection survives a later
 * sync, because the person's decision outranks a repeated observation.
 */

import { appendEvent } from "../events/stream.js";
import { EVENT_TYPE } from "../events/types.js";
import type { MediaType } from "../domain.js";
import type { MediaFavourite, MediaFavouriteKind } from "../integrations/media-server.js";
import {
  countTasteCandidateRows,
  inTasteCandidateTransaction,
  selectTasteCandidateBySubject,
  selectTasteCandidateEvidence,
  selectTasteCandidateRow,
  selectTasteCandidateRows,
  selectTasteCandidateSummary,
  type TasteCandidateEvidenceRow,
  type TasteCandidateFilter,
  type TasteCandidateIdentity,
  type TasteCandidateRow,
  type TasteCandidateSummaryRow,
  type TasteCandidateWriter,
} from "../persist/taste-candidates.js";
import { findTasteArtist, saveTasteArtist } from "./artists.js";
import { normaliseMbid } from "./mbid.js";
import { requireTrimmedText } from "../validators.js";

export const FAVOURITE_SOURCES = ["jellyfin", "emby", "plex"] as const;
export type FavouriteSource = (typeof FAVOURITE_SOURCES)[number];

export function isFavouriteSource(value: unknown): value is FavouriteSource {
  return typeof value === "string" && (FAVOURITE_SOURCES as readonly string[]).includes(value);
}

export const TASTE_CANDIDATE_STATUSES = ["pending", "accepted", "rejected", "ignored"] as const;
export type TasteCandidateStatus = (typeof TASTE_CANDIDATE_STATUSES)[number];

export const TASTE_CANDIDATE_STATUS = {
  pending: "pending",
  accepted: "accepted",
  rejected: "rejected",
  ignored: "ignored",
} as const satisfies Readonly<Record<TasteCandidateStatus, TasteCandidateStatus>>;

export function isTasteCandidateStatus(value: unknown): value is TasteCandidateStatus {
  return (
    typeof value === "string" &&
    (TASTE_CANDIDATE_STATUSES as readonly string[]).includes(value)
  );
}

export const TASTE_CANDIDATE_SUBJECT_KINDS = ["artist", "movie", "series"] as const;
export type TasteCandidateSubjectKind = (typeof TASTE_CANDIDATE_SUBJECT_KINDS)[number];

export const TASTE_CANDIDATE_PROVIDERS = ["musicbrainz", "tmdb", "imdb", "tvdb"] as const;
export type TasteCandidateProvider = (typeof TASTE_CANDIDATE_PROVIDERS)[number];

export const TASTE_CANDIDATE_RELATIONS = [
  "new",
  "accepted",
  "in-taste",
  "blocked",
  "rejected",
  "ignored",
] as const;
export type TasteCandidateRelation = (typeof TASTE_CANDIDATE_RELATIONS)[number];

export const TASTE_CANDIDATE_RELATION = {
  new: "new",
  accepted: "accepted",
  "in-taste": "in-taste",
  blocked: "blocked",
  rejected: "rejected",
  ignored: "ignored",
} as const satisfies Readonly<Record<TasteCandidateRelation, TasteCandidateRelation>>;

/** MusicBrainz's own "Various Artists" artist, never a useful seed. */
const VARIOUS_ARTISTS_MBID = "89ad4ac3-39f7-470e-963a-56509c546377";

export interface FavouriteEvidenceInput {
  readonly itemId: string;
  readonly itemType: MediaFavouriteKind;
  readonly itemName: string;
  readonly albumName: string | null;
}

export interface FavouriteCandidatePlan {
  readonly mediaType: MediaType;
  readonly subjectKind: TasteCandidateSubjectKind;
  readonly provider: TasteCandidateProvider;
  readonly subjectId: string;
  readonly name: string | null;
  readonly disambiguation: string | null;
  readonly evidence: readonly FavouriteEvidenceInput[];
}

export interface UnresolvedFavourite {
  readonly itemId: string;
  readonly itemType: MediaFavouriteKind;
  readonly itemName: string;
  readonly mediaType: MediaType;
  readonly artistName: string | null;
  readonly reason: "missing-mbid" | "missing-provider-id" | "various-artists";
}

export interface FavouriteCandidatePlanResult {
  readonly candidates: readonly FavouriteCandidatePlan[];
  readonly unresolved: readonly UnresolvedFavourite[];
}

function providerId(favourite: MediaFavourite, name: string): string | undefined {
  for (const [key, value] of Object.entries(favourite.providerIds)) {
    if (key.toLowerCase() === name) {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function firstNonEmpty(...values: readonly (string | undefined | null)[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function isVariousArtists(name: string | null, mbid: string): boolean {
  return mbid === VARIOUS_ARTISTS_MBID || (name !== null && /^various artists$/i.test(name));
}

/**
 * The artist a music favourite points at, or the reason it cannot name one.
 *
 * The track's album artist is the normal seed. A compilation's album artist is
 * "Various Artists", which is a container rather than an act, so the track
 * artist is the better subject there.
 */
function artistOf(
  favourite: MediaFavourite,
): { mbid: string; name: string | null } | { reason: "missing-mbid" | "various-artists" } {
  if (favourite.kind === "artist") {
    const mbid = normaliseMbid(providerId(favourite, "musicbrainzartist"));
    return mbid.length === 0
      ? { reason: "missing-mbid" }
      : { mbid, name: firstNonEmpty(favourite.name) };
  }

  const albumArtistMbid = providerId(favourite, "musicbrainzalbumartist") ?? "";
  const albumArtistName = favourite.albumArtistName ?? null;
  const albumArtistIsVarious = isVariousArtists(
    albumArtistName,
    normaliseMbid(albumArtistMbid),
  );

  if (favourite.kind === "album") {
    if (albumArtistIsVarious) return { reason: "various-artists" };
    const mbid =
      normaliseMbid(albumArtistMbid) || normaliseMbid(providerId(favourite, "musicbrainzartist"));
    if (mbid.length === 0) return { reason: "missing-mbid" };
    return { mbid, name: firstNonEmpty(albumArtistName, favourite.artistName) };
  }

  if (!albumArtistIsVarious) {
    const albumMbid = normaliseMbid(albumArtistMbid);
    if (albumMbid.length > 0) {
      return { mbid: albumMbid, name: firstNonEmpty(albumArtistName, favourite.artistName) };
    }
  }

  const mbid = normaliseMbid(providerId(favourite, "musicbrainzartist"));
  if (mbid.length === 0) return { reason: "missing-mbid" };
  return { mbid, name: firstNonEmpty(favourite.artistName, albumArtistName) };
}

type ResolvedSubject = {
  readonly mediaType: MediaType;
  readonly subjectKind: TasteCandidateSubjectKind;
  readonly provider: TasteCandidateProvider;
  readonly subjectId: string;
  readonly name: string | null;
};

type SubjectResolution =
  | ResolvedSubject
  | { readonly mediaType: MediaType; readonly reason: UnresolvedFavourite["reason"] };

function screenProvider(
  favourite: MediaFavourite,
  providers: readonly TasteCandidateProvider[],
): { provider: TasteCandidateProvider; subjectId: string } | null {
  for (const provider of providers) {
    const value = providerId(favourite, provider)?.trim();
    if (value !== undefined && value.length > 0) {
      return { provider, subjectId: value };
    }
  }
  return null;
}

function subjectOf(favourite: MediaFavourite): SubjectResolution {
  if (favourite.kind === "movie") {
    const chosen = screenProvider(favourite, ["tmdb", "imdb"]);
    if (chosen === null) return { mediaType: "movie", reason: "missing-provider-id" };
    return {
      mediaType: "movie",
      subjectKind: "movie",
      provider: chosen.provider,
      subjectId: chosen.subjectId,
      name: firstNonEmpty(favourite.name),
    };
  }

  if (favourite.kind === "series") {
    const chosen = screenProvider(favourite, ["tmdb", "tvdb", "imdb"]);
    if (chosen === null) return { mediaType: "tv", reason: "missing-provider-id" };
    return {
      mediaType: "tv",
      subjectKind: "series",
      provider: chosen.provider,
      subjectId: chosen.subjectId,
      name: firstNonEmpty(favourite.name),
    };
  }

  const artist = artistOf(favourite);
  if ("reason" in artist) return { mediaType: "music", reason: artist.reason };
  return {
    mediaType: "music",
    subjectKind: "artist",
    provider: "musicbrainz",
    subjectId: artist.mbid,
    name: artist.name,
  };
}

/**
 * Fold favourites into one candidate per subject. The order is the input order,
 * so a repeated sync with the same server answer produces the same plan.
 */
export function planFavouriteCandidates(
  favourites: readonly MediaFavourite[],
): FavouriteCandidatePlanResult {
  const bySubject = new Map<
    string,
    { subject: ResolvedSubject; evidence: FavouriteEvidenceInput[] }
  >();
  const unresolved: UnresolvedFavourite[] = [];

  for (const favourite of favourites) {
    const subject = subjectOf(favourite);
    if ("reason" in subject) {
      unresolved.push({
        itemId: favourite.id,
        itemType: favourite.kind,
        itemName: favourite.name,
        mediaType: subject.mediaType,
        artistName: firstNonEmpty(favourite.albumArtistName, favourite.artistName),
        reason: subject.reason,
      });
      continue;
    }

    const evidence: FavouriteEvidenceInput = {
      itemId: favourite.id,
      itemType: favourite.kind,
      itemName: favourite.name,
      albumName: favourite.albumName ?? null,
    };
    const key = [
      subject.mediaType,
      subject.subjectKind,
      subject.provider,
      subject.subjectId,
    ].join("\u0000");
    const existing = bySubject.get(key);
    if (existing === undefined) {
      bySubject.set(key, { subject, evidence: [evidence] });
    } else {
      existing.subject = {
        ...existing.subject,
        name: existing.subject.name ?? subject.name,
      };
      existing.evidence.push(evidence);
    }
  }

  return {
    candidates: [...bySubject.values()].map(({ subject, evidence }) => ({
      ...subject,
      disambiguation: null,
      evidence,
    })),
    unresolved,
  };
}

export interface FavouriteSyncInput {
  readonly source: FavouriteSource;
  readonly instanceId: string;
  readonly userId: string;
  readonly favourites: readonly MediaFavourite[];
  readonly actor: string;
  readonly dryRun?: boolean;
}

export interface FavouriteSyncResult {
  readonly source: FavouriteSource;
  readonly instanceId: string;
  readonly userId: string;
  readonly dryRun: boolean;
  readonly considered: number;
  readonly resolved: number;
  readonly unresolved: readonly UnresolvedFavourite[];
  readonly candidates: number;
  readonly pending: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly ignored: number;
  readonly alreadySeed: number;
  readonly alreadyBlocked: number;
  readonly evidence: number;
}

function conflictStatus(
  candidate: FavouriteCandidatePlan,
): { status: "ignored"; reason: "already-seed" | "already-blocked" } | null {
  if (
    candidate.mediaType !== "music" ||
    candidate.subjectKind !== "artist" ||
    candidate.provider !== "musicbrainz"
  ) {
    return null;
  }
  const saved = findTasteArtist(candidate.subjectId);
  if (saved === undefined) return null;
  return saved.role === "seed"
    ? { status: TASTE_CANDIDATE_STATUS.ignored, reason: "already-seed" }
    : { status: TASTE_CANDIDATE_STATUS.ignored, reason: "already-blocked" };
}

function nextStatus(
  existing: TasteCandidateRow | undefined,
  conflict: { status: "ignored"; reason: "already-seed" | "already-blocked" } | null,
): { status: TasteCandidateStatus; reason: string | null } {
  if (existing?.status === TASTE_CANDIDATE_STATUS.accepted) {
    return { status: TASTE_CANDIDATE_STATUS.accepted, reason: existing.reason };
  }
  if (existing?.status === TASTE_CANDIDATE_STATUS.rejected) {
    return { status: TASTE_CANDIDATE_STATUS.rejected, reason: existing.reason };
  }

  if (conflict !== null) return conflict;

  if (
    existing?.status === TASTE_CANDIDATE_STATUS.ignored &&
    (existing.reason === "already-seed" || existing.reason === "already-blocked")
  ) {
    // The artist left the list that made the candidate ignorable. The evidence
    // still points at them, so the suggestion becomes actionable again.
    return { status: TASTE_CANDIDATE_STATUS.pending, reason: null };
  }

  return {
    status:
      existing?.status === TASTE_CANDIDATE_STATUS.ignored
        ? TASTE_CANDIDATE_STATUS.ignored
        : TASTE_CANDIDATE_STATUS.pending,
    reason: existing?.status === TASTE_CANDIDATE_STATUS.ignored ? existing.reason : null,
  };
}

/**
 * Upsert one sync's candidates and evidence, or preview the same decision
 * without writing when `dryRun` is set.
 *
 * The dry run reads the same existing rows a write would read, so the counts a
 * person previews are the counts the next write would produce.
 */
export function syncFavouriteCandidates(input: FavouriteSyncInput): FavouriteSyncResult {
  if (!isFavouriteSource(input.source)) {
    throw new TypeError("source must be jellyfin, emby or plex");
  }
  const instanceId = requireTrimmedText(input.instanceId, "instanceId");
  const userId = requireTrimmedText(input.userId, "userId");
  requireTrimmedText(input.actor, "actor");
  const at = new Date().toISOString();
  const plan = planFavouriteCandidates(input.favourites);

  const counts: Record<TasteCandidateStatus, number> = {
    [TASTE_CANDIDATE_STATUS.pending]: 0,
    [TASTE_CANDIDATE_STATUS.accepted]: 0,
    [TASTE_CANDIDATE_STATUS.rejected]: 0,
    [TASTE_CANDIDATE_STATUS.ignored]: 0,
  };
  let alreadySeed = 0;
  let alreadyBlocked = 0;
  let evidence = 0;

  const apply = (writer?: TasteCandidateWriter): void => {
    for (const candidate of plan.candidates) {
      const identity: TasteCandidateIdentity = {
        mediaType: candidate.mediaType,
        subjectKind: candidate.subjectKind,
        provider: candidate.provider,
        subjectId: candidate.subjectId,
      };
      const existing =
        writer === undefined
          ? selectTasteCandidateBySubject(input.source, instanceId, identity)
          : writer.readBySubject(input.source, instanceId, identity);
      const conflict = conflictStatus(candidate);
      if (conflict?.reason === "already-seed") alreadySeed += 1;
      if (conflict?.reason === "already-blocked") alreadyBlocked += 1;
      const next = nextStatus(existing, conflict);
      counts[next.status] += 1;
      evidence += candidate.evidence.length;

      if (writer === undefined) continue;

      const id =
        existing === undefined
          ? writer.insert({
              source: input.source,
              instanceId,
              mediaType: candidate.mediaType,
              subjectKind: candidate.subjectKind,
              provider: candidate.provider,
              subjectId: candidate.subjectId,
              name: candidate.name,
              disambiguation: candidate.disambiguation,
              status: next.status,
              reason: next.reason,
              createdAt: at,
              updatedAt: at,
            })
          : existing.id;

      if (existing !== undefined) {
        writer.update(existing.id, {
          name: existing.name ?? candidate.name,
          disambiguation: existing.disambiguation ?? candidate.disambiguation,
          status: next.status,
          reason: next.reason,
          updatedAt: at,
        });
      }

      writer.upsertEvidence(
        candidate.evidence.map((entry) => ({
          candidateId: id,
          userId,
          itemId: entry.itemId,
          itemType: entry.itemType,
          itemName: entry.itemName,
          albumName: entry.albumName,
          observedAt: at,
        })),
      );
    }
  };

  if (input.dryRun === true) apply();
  else inTasteCandidateTransaction((writer) => apply(writer));

  return {
    source: input.source,
    instanceId,
    userId,
    dryRun: input.dryRun === true,
    considered: input.favourites.length,
    resolved: plan.candidates.length,
    unresolved: plan.unresolved,
    candidates: plan.candidates.length,
    pending: counts.pending,
    accepted: counts.accepted,
    rejected: counts.rejected,
    ignored: counts.ignored,
    alreadySeed,
    alreadyBlocked,
    evidence,
  };
}

export interface TasteCandidateEvidenceView {
  readonly userId: string;
  readonly itemId: string;
  readonly itemType: string;
  readonly itemName: string;
  readonly albumName: string | null;
  readonly observedAt: string;
}

export interface TasteCandidateView {
  readonly id: number;
  readonly source: string;
  readonly instanceId: string;
  readonly mediaType: MediaType;
  readonly subjectKind: TasteCandidateSubjectKind;
  readonly provider: TasteCandidateProvider;
  readonly subjectId: string;
  /** MusicBrainz artist id for a music candidate; null for every other subject. */
  readonly mbid: string | null;
  readonly name: string | null;
  readonly disambiguation: string | null;
  readonly status: TasteCandidateStatus;
  readonly relation: TasteCandidateRelation;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly evidence: readonly TasteCandidateEvidenceView[];
}

export interface TasteCandidateInbox {
  readonly candidates: readonly TasteCandidateView[];
  readonly total: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly relations: Readonly<Record<string, number>>;
  readonly mediaCounts: Readonly<Record<string, number>>;
}

function relationOf(status: string, reason: string | null): TasteCandidateRelation {
  if (status === TASTE_CANDIDATE_STATUS.pending) return TASTE_CANDIDATE_RELATION.new;
  if (status === TASTE_CANDIDATE_STATUS.accepted) return TASTE_CANDIDATE_RELATION.accepted;
  if (status === TASTE_CANDIDATE_STATUS.rejected) return TASTE_CANDIDATE_RELATION.rejected;
  if (status === TASTE_CANDIDATE_STATUS.ignored) {
    if (reason === "already-seed") return TASTE_CANDIDATE_RELATION["in-taste"];
    if (reason === "already-blocked") return TASTE_CANDIDATE_RELATION.blocked;
  }
  return TASTE_CANDIDATE_RELATION.ignored;
}

function summarize(rows: readonly TasteCandidateSummaryRow[]): {
  counts: Record<string, number>;
  relations: Record<string, number>;
  mediaCounts: Record<string, number>;
} {
  const counts: Record<string, number> = {
    [TASTE_CANDIDATE_STATUS.pending]: 0,
    [TASTE_CANDIDATE_STATUS.accepted]: 0,
    [TASTE_CANDIDATE_STATUS.rejected]: 0,
    [TASTE_CANDIDATE_STATUS.ignored]: 0,
  };
  const relations: Record<string, number> = Object.fromEntries(
    TASTE_CANDIDATE_RELATIONS.map((relation) => [relation, 0]),
  );
  const mediaCounts: Record<string, number> = { music: 0, movie: 0, tv: 0 };
  for (const row of rows) {
    const count = Number(row.count);
    counts[row.status] = (counts[row.status] ?? 0) + count;
    const relation = relationOf(row.status, row.reason);
    relations[relation] = (relations[relation] ?? 0) + count;
    mediaCounts[row.media_type] = (mediaCounts[row.media_type] ?? 0) + count;
  }
  return { counts, relations, mediaCounts };
}

function evidenceView(row: TasteCandidateEvidenceRow): TasteCandidateEvidenceView {
  return {
    userId: row.user_id,
    itemId: row.item_id,
    itemType: row.item_type,
    itemName: row.item_name,
    albumName: row.album_name,
    observedAt: row.observed_at,
  };
}

function candidateView(
  row: TasteCandidateRow,
  evidence: readonly TasteCandidateEvidenceRow[],
): TasteCandidateView {
  return {
    id: row.id,
    source: row.source,
    instanceId: row.instance_id,
    mediaType: row.media_type as MediaType,
    subjectKind: row.subject_kind as TasteCandidateSubjectKind,
    provider: row.provider as TasteCandidateProvider,
    subjectId: row.subject_id,
    mbid: row.provider === "musicbrainz" ? row.subject_id : null,
    name: row.name,
    disambiguation: row.disambiguation,
    status: row.status as TasteCandidateStatus,
    relation: relationOf(row.status, row.reason),
    reason: row.reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    evidence: evidence.filter((entry) => entry.candidate_id === row.id).map(evidenceView),
  };
}

export function listTasteCandidateInbox(
  filter?: TasteCandidateFilter,
  limit?: number,
  offset?: number,
): TasteCandidateInbox {
  const rows = selectTasteCandidateRows(filter, limit, offset);
  const evidence = selectTasteCandidateEvidence(rows.map((row) => row.id));
  const summary = summarize(selectTasteCandidateSummary());
  return {
    candidates: rows.map((row) => candidateView(row, evidence)),
    total: countTasteCandidateRows(filter),
    ...summary,
  };
}

export class TasteCandidateError extends Error {
  readonly code: "blocked" | "accepted";

  constructor(code: "blocked" | "accepted", message: string) {
    super(message);
    this.name = "TasteCandidateError";
    this.code = code;
  }
}

export interface TasteCandidateDecision {
  readonly candidate: TasteCandidateView;
  readonly changed: boolean;
}

function decisionView(id: number): TasteCandidateView {
  const row = selectTasteCandidateRow(id);
  if (row === undefined) throw new Error(`candidate ${id} disappeared after its decision`);
  const evidence = selectTasteCandidateEvidence([id]);
  return candidateView(row, evidence);
}

function isMusicArtist(row: TasteCandidateRow): boolean {
  return row.media_type === "music" && row.subject_kind === "artist" && row.provider === "musicbrainz";
}

export function acceptTasteCandidate(id: number, actor: string): TasteCandidateDecision | null {
  const by = requireTrimmedText(actor, "actor");
  const existing = selectTasteCandidateRow(id);
  if (existing === undefined) return null;
  if (existing.status === TASTE_CANDIDATE_STATUS.accepted) {
    return { candidate: decisionView(id), changed: false };
  }

  const label = existing.name ?? existing.subject_id;
  const musicArtist = isMusicArtist(existing);
  const saved = musicArtist ? findTasteArtist(existing.subject_id) : undefined;
  if (saved?.role === "blocked") {
    throw new TasteCandidateError(
      "blocked",
      `${label} is blocked; remove the block before seeding it`,
    );
  }

  const now = new Date().toISOString();
  const alreadySeed = saved?.role === "seed";
  inTasteCandidateTransaction((writer) => {
    if (musicArtist && !alreadySeed) {
      const result = saveTasteArtist(
        {
          role: "seed",
          mbid: existing.subject_id,
          name: existing.name,
          disambiguation: existing.disambiguation,
        },
        by,
      );
      if (!result.ok) {
        throw new TasteCandidateError(
          "blocked",
          `${label} is in the blocked list; remove it before seeding it`,
        );
      }
    }
    writer.setStatus(
      id,
      TASTE_CANDIDATE_STATUS.accepted,
      alreadySeed ? "already-seed" : null,
      now,
      by,
      now,
    );
    appendEvent({
      type: EVENT_TYPE.tasteCandidateAccepted,
      actor: by,
      at: now,
      mediaType: existing.media_type as MediaType,
      subjectKind: existing.subject_kind,
      subjectId: existing.subject_id,
      payload: {
        candidateId: id,
        source: existing.source,
        instanceId: existing.instance_id,
        provider: existing.provider,
        ...(musicArtist ? { alreadySeed } : { acceptedLike: true }),
      },
    });
  });

  return { candidate: decisionView(id), changed: true };
}

export function rejectTasteCandidate(id: number, actor: string): TasteCandidateDecision | null {
  const by = requireTrimmedText(actor, "actor");
  const existing = selectTasteCandidateRow(id);
  if (existing === undefined) return null;
  const label = existing.name ?? existing.subject_id;
  if (existing.status === TASTE_CANDIDATE_STATUS.accepted) {
    const why = isMusicArtist(existing)
      ? "is already seeded; unseed it before rejecting the candidate"
      : "is already accepted; the like is already recorded";
    throw new TasteCandidateError("accepted", `${label} ${why}`);
  }
  if (existing.status === TASTE_CANDIDATE_STATUS.rejected) {
    return { candidate: decisionView(id), changed: false };
  }

  const now = new Date().toISOString();
  inTasteCandidateTransaction((writer) => {
    writer.setStatus(id, TASTE_CANDIDATE_STATUS.rejected, null, now, by, now);
    appendEvent({
      type: EVENT_TYPE.tasteCandidateRejected,
      actor: by,
      at: now,
      mediaType: existing.media_type as MediaType,
      subjectKind: existing.subject_kind,
      subjectId: existing.subject_id,
      payload: {
        candidateId: id,
        source: existing.source,
        instanceId: existing.instance_id,
        provider: existing.provider,
      },
    });
  });

  return { candidate: decisionView(id), changed: true };
}
