/**
 * Mapping favourite observations onto candidate subjects.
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
 */

import type { MediaType } from "../domain.js";
import type { MediaFavourite } from "../integrations/media-server.js";
import { normaliseMbid } from "./mbid.js";
import type {
  FavouriteCandidatePlanResult,
  FavouriteEvidenceInput,
  TasteCandidateProvider,
  TasteCandidateSubjectKind,
  UnresolvedFavourite,
} from "./candidates-model.js";

/** MusicBrainz's own "Various Artists" artist, never a useful seed. */
const VARIOUS_ARTISTS_MBID = "89ad4ac3-39f7-470e-963a-56509c546377";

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

