/**
 * `music.release` — the domain Overture proved in production.
 *
 * A release is the unit, not an artist and not an album title. The candidate's
 * `releaseId` is the provider-agnostic subject id; the artist and title are
 * display attributes. That is exactly the shape the old `run_decisions` schema
 * lacked, and it is why the same release cannot be added twice.
 *
 * The five discovery signals are stored pre-weight by the shared record:
 * chart, relevance, popularity, recency and radio. Recency comes from the
 * shared clamp, so a future-dated pre-order cannot outrank a release out today.
 * Relevance carries the taste: the run's active genre map can raise the
 * source's own signal, and two validators turn a blocked artist or an
 * all-excluded genre set into a recorded rejection.
 */

import { GATE, OUTCOME } from "../../domain.js";
import { MediaPolicy } from "../../engine/registry.js";
import type { Validation, Validator } from "../../engine/types.js";
import { genreWeightFor, normaliseGenre, normaliseMbid } from "../../taste/index.js";
import type {
  CandidateSource,
  DiscoveryPolicyContext,
  DiscoveryTaste,
  OwnershipOracle,
  WantedDomain,
} from "../types.js";
import { fieldScorer, recencyScorer, tasteRelevanceEvidence, tasteRelevanceScorer, unrankedRater } from "../scorers.js";
import { trimmedText } from "../../text/values.js";

export interface MusicReleaseCandidate {
  /** Provider-agnostic release id; the subject. */
  readonly releaseId: string;
  /** MusicBrainz artist id; optional so an old source keeps working. */
  readonly artistId?: string;
  readonly artist?: string;
  readonly title: string;
  /** Provider genre names, compared to the taste in canonical form. Absence is not a rejection. */
  readonly genres?: readonly string[];
  /** ISO date or date-time. Absent is allowed; an invalid value is `date_precision`. */
  readonly released?: string;
  /** Primary type from the provider: album, ep, single, ... */
  readonly releaseType?: string;
  /** Secondary types such as compilation or live; a source filters its own. */
  readonly secondaryTypes?: readonly string[];
  /** A 0..1 chart component, not a raw rank: rank one is 1.0 and the tail is 0. */
  readonly chart?: number;
  readonly relevance?: number;
  readonly popularity?: number;
  readonly radio?: number;
}

function releasedDateValidator(): Validator<MusicReleaseCandidate> {
  return {
    id: "wanted.music.date",
    version: 1,
    validate(candidate: MusicReleaseCandidate) {
      const released = candidate.released;
      if (released === undefined || released === null || released === "") return [];
      if (typeof released !== "string" || Number.isNaN(Date.parse(released))) {
        return [
          {
            code: GATE.datePrecision,
            severity: "reject",
            message: `released ${String(released)} is not a valid date`,
          },
        ];
      }
      return [];
    },
  };
}

/**
 * A blocked artist is never published, whatever its score. The candidate is
 * still recorded with the gate, so "why wasn't this grabbed" stays answerable.
 * Ids are compared normalised: a provider may return the same artist in a
 * different case, and that is the same artist.
 */
function blockedArtistValidator(taste: DiscoveryTaste): Validator<MusicReleaseCandidate> {
  const blocked = new Set<string>();
  for (const id of taste.blockedArtists) {
    const normalised = normaliseMbid(id);
    if (normalised.length > 0) blocked.add(normalised);
  }

  return {
    id: "wanted.music.blocked-artist",
    version: 1,
    validate(candidate: MusicReleaseCandidate) {
      if (blocked.size === 0) return [];
      const artistId = normaliseMbid(candidate.artistId);
      if (artistId.length === 0 || !blocked.has(artistId)) return [];
      const label = trimmedText(candidate.artist) || artistId;
      return [
        {
          code: GATE.blockedSubject,
          severity: "reject",
          message: `artist ${label} (${artistId}) is blocked in the taste`,
        },
      ];
    },
  };
}

/**
 * A release whose every named genre is excluded is irrelevant by definition.
 * An unknown genre is not excluded and a candidate with no genres gets no
 * reason: both keep their own relevance signal and are judged on it.
 */
function excludedGenreValidator(taste: DiscoveryTaste): Validator<MusicReleaseCandidate> {
  const excluded = new Set<string>();
  for (const genre of taste.excludeGenres) {
    const normalised = normaliseGenre(genre);
    if (normalised.length > 0) excluded.add(normalised);
  }

  return {
    id: "wanted.music.genre",
    version: 1,
    validate(candidate: MusicReleaseCandidate) {
      if (excluded.size === 0) return [];
      const genres: string[] = [];
      for (const raw of candidate.genres ?? []) {
        const genre = normaliseGenre(raw);
        if (genre.length > 0) genres.push(genre);
      }
      if (genres.length === 0) return [];
      if (!genres.every((genre) => excluded.has(genre))) return [];
      return [
        {
          code: GATE.genreRelevance,
          severity: "reject",
          message: `every genre on this release is excluded: ${genres.join(", ")}`,
        },
      ];
    },
  };
}

/**
 * The deployed relevance gates: no tags is not the same as no match.
 *
 * A fresh release usually arrives without genres; MusicBrainz has nothing to
 * compare, so the old job recorded `no_tags` and moved on. Tags that match no
 * preferred genre are `genre_relevance`. A chart placing is its own
 * justification and bypasses both, which is why a chart album can be admitted
 * without a tag lookup. When the operator has cleared the taste map there is no
 * preference to miss, so neither gate applies.
 */
function genreEvidenceValidator(taste: DiscoveryTaste): Validator<MusicReleaseCandidate> {
  const hasTaste = Object.values(taste.preferredGenres).some(
    (weight) => typeof weight === "number" && weight > 0,
  );

  return {
    id: "wanted.music.genre-evidence",
    version: 1,
    validate(candidate: MusicReleaseCandidate) {
      if (!hasTaste) return [];
      if ((candidate.chart ?? 0) > 0) return [];
      // A tag gate needs an artist to look tags up for. An indexer RSS row has
      // no MBID yet; rejecting it for missing tags would reject every feed item
      // before the identity path has had a chance to resolve it.
      if (normaliseMbid(candidate.artistId).length === 0) return [];
      const genres: string[] = [];
      for (const raw of candidate.genres ?? []) {
        const genre = normaliseGenre(raw);
        if (genre.length > 0) genres.push(genre);
      }
      if (genres.length === 0) {
        return [
          {
            code: GATE.noTags,
            severity: "reject",
            message: "no genre tags to compare with the taste",
          },
        ];
      }
      const matched = genres.some((genre) => genreWeightFor(genre, taste.preferredGenres) > 0);
      if (matched) return [];
      return [
        {
          code: GATE.genreRelevance,
          severity: "reject",
          message: `genres ${genres.join(", ")} match none of the preferred genres`,
        },
      ];
    },
  };
}

export function musicPolicy(context: DiscoveryPolicyContext): MediaPolicy<MusicReleaseCandidate> {
  return new MediaPolicy<MusicReleaseCandidate>("music")
    .registerRater(unrankedRater("wanted.music"))
    .registerScorer(fieldScorer("chart", (candidate) => candidate.chart))
    .registerScorer(
      tasteRelevanceScorer<MusicReleaseCandidate>({
        genres: context.taste.preferredGenres,
        readRelevance: (candidate) => candidate.relevance,
        readGenres: (candidate) => candidate.genres,
      }),
    )
    .registerScorer(fieldScorer("popularity", (candidate) => candidate.popularity))
    .registerScorer(
      recencyScorer((candidate) => candidate.released, context.now, context.lookbackDays),
    )
    .registerScorer(fieldScorer("radio", (candidate) => candidate.radio))
    .registerValidator(blockedArtistValidator(context.taste))
    .registerValidator(releasedDateValidator())
    .registerValidator(excludedGenreValidator(context.taste))
    .registerValidator(genreEvidenceValidator(context.taste));
}

/** No release without a date is promoted: a wanted list entry must be findable. */
function hasReleaseDate(candidate: MusicReleaseCandidate): boolean {
  return (
    trimmedText(candidate.title).length > 0 &&
    typeof candidate.released === "string" &&
    candidate.released.trim().length > 0 &&
    !Number.isNaN(Date.parse(candidate.released))
  );
}

export function musicPromoteWhen(
  candidate: MusicReleaseCandidate,
  validation: Validation,
): boolean {
  return validation.outcome === OUTCOME.approved && hasReleaseDate(candidate);
}

function explainMusic(candidate: MusicReleaseCandidate, taste: DiscoveryTaste, contributions: Readonly<Record<string, number>>): string | null {
  const evidence = tasteRelevanceEvidence(candidate.relevance, candidate.genres, taste.preferredGenres);
  const matched = (contributions.relevance ?? 0) > 0 && evidence.genre !== null ? evidence : null;
  const signals: Record<string, string> = {
    chart: "chart placement", popularity: "popularity", recency: "release recency",
    radio: "radio airplay", relevance: "source relevance",
  };
  const ranked = Object.entries(contributions)
    .filter(([key, value]) => value > 0 && (key !== "relevance" || matched === null))
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => signals[key])
    .filter((signal) => signal !== undefined);
  const match = matched === null ? null : tasteMatchSentence(matched);
  const other = ranked.length === 0 ? null
    : `${match === null ? "Scored on" : "Also scored on"} ${new Intl.ListFormat("en").format(ranked)}.`;
  return [match, other].filter((part) => part !== null).join(" ") || null;
}

/**
 * Name the gain that matched, and how. A broad family tag ("Metal" on the
 * metal chart) says which family the release is in; naming both the key and
 * the tag keeps that match honest instead of claiming the tag was the genre.
 */
function tasteMatchSentence(evidence: ReturnType<typeof tasteRelevanceEvidence>): string | null {
  if (evidence.genre === null) return null;
  const gain = evidence.gain === null ? "" : ` (${String(evidence.gain)}×)`;
  if (evidence.family && evidence.key !== null) {
    return `Matched your taste for ${evidence.key}${gain} through the ${evidence.tag ?? evidence.genre} family.`;
  }
  // A stem match: the tag names a subgenre of the key ("power metal" for
  // "metal"), so say the tag matched and name the gain's key.
  if (
    evidence.key !== null &&
    normaliseGenre(evidence.genre) !== normaliseGenre(evidence.key) &&
    evidence.gain !== null
  ) {
    return `Matched your taste for ${evidence.genre} (${evidence.key} ${String(evidence.gain)}×).`;
  }
  return `Matched your taste for ${evidence.genre}${gain}.`;
}

export function musicIdentify(candidate: MusicReleaseCandidate): { subjectId: string; subjectName: string } {
  const releaseId = trimmedText(candidate.releaseId);
  if (releaseId.length === 0) throw new TypeError("music candidate has no releaseId");
  const artist = trimmedText(candidate.artist);
  const title = trimmedText(candidate.title);
  const name = artist.length > 0 && title.length > 0 ? `${artist} — ${title}` : title || releaseId;
  return { subjectId: releaseId, subjectName: name };
}

/** Wire the library later without making the domain depend on it. */
export function musicOwnership(
  owned: (releaseId: string) => boolean,
): OwnershipOracle<MusicReleaseCandidate> {
  return {
    async owned(candidate: MusicReleaseCandidate): Promise<boolean> {
      return owned(candidate.releaseId);
    },
  };
}

/** The wanted domain id for music releases. */
export const MUSIC_RELEASE_DOMAIN_ID = "music.release";

export interface MusicDomainOptions {
  readonly sources?: readonly CandidateSource<MusicReleaseCandidate>[];
  readonly ownership?: OwnershipOracle<MusicReleaseCandidate>;
}

export function createMusicDomain(
  options: MusicDomainOptions = {},
): WantedDomain<MusicReleaseCandidate> {
  return {
    id: MUSIC_RELEASE_DOMAIN_ID,
    mediaType: "music",
    subjectKind: "release",
    label: "Music releases",
    description:
      "Album and single releases proposed by charts, genre relevance and radio evidence. The release is the unit; the artist is a credit on it.",
    unit: "release",
    sources: [...(options.sources ?? [])],
    ...(options.ownership === undefined ? {} : { ownership: options.ownership }),
    promoteWhen: musicPromoteWhen,
    require: { fields: ["title"] },
    identify: musicIdentify,
    createPolicy: musicPolicy,
    explain: explainMusic,
  };
}
