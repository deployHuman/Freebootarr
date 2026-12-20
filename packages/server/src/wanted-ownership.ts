/**
 * The wanted engine's ownership oracle, answered by the library record.
 *
 * A release, film or episode is owned when a library row names its exact
 * subject id — whether an import placed it, a scan adopted it, or the organiser
 * moved it. The comparison is the identity, never a title, so a rename cannot
 * make an owned subject wanted again.
 *
 * An identity the domain cannot derive is not owned: the oracle returns false
 * rather than throwing a candidate-shape error into the discovery run.
 */

import {
  libraryHasSubject,
  movieIdentify,
  musicOwnership,
  tvIdentify,
  type MovieFeatureCandidate,
  type MusicReleaseCandidate,
  type OwnershipOracle,
  type TvEpisodeCandidate,
} from "@freebootarr/core";

export function musicLibraryOwnership(): OwnershipOracle<MusicReleaseCandidate> {
  return musicOwnership((releaseId) =>
    libraryHasSubject({ mediaType: "music", subjectKind: "release", subjectId: releaseId }),
  );
}

export function movieLibraryOwnership(): OwnershipOracle<MovieFeatureCandidate> {
  return {
    async owned(candidate) {
      try {
        const { subjectId } = movieIdentify(candidate);
        return libraryHasSubject({ mediaType: "movie", subjectKind: "movie", subjectId });
      } catch {
        return false;
      }
    },
  };
}

export function tvLibraryOwnership(): OwnershipOracle<TvEpisodeCandidate> {
  return {
    async owned(candidate) {
      try {
        const { subjectId } = tvIdentify(candidate);
        return libraryHasSubject({ mediaType: "tv", subjectKind: "episode", subjectId });
      } catch {
        return false;
      }
    },
  };
}
