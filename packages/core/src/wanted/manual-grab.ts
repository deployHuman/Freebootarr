/**
 * Turning a chosen search result into an approved manual grab.
 *
 * The dashboard used to ask the operator for an "Approved decision ID" before
 * sending a search result, and an empty answer downloaded the release without
 * linking a decision — so the importer refused to place it. The decision a
 * manual override needs is a fact this module can write itself: the release is
 * judged against the same media policies the automatic path uses, then recorded
 * as approved with a reason that says it was chosen by a person.
 *
 * The subject of a generic search grab is derived from the release itself
 * (category family plus parsed title) because that search is not tied to a
 * wanted item. A grab from a wanted item uses the wanted item's own subject
 * instead, so its import updates the matching row.
 */

import { createHash } from "node:crypto";

import { categoryRootOf } from "../indexers/categories.js";
import type { Release } from "../indexers/index.js";
import { ACTION, OUTCOME, type MediaType } from "../domain.js";
import { createMoviePolicy } from "../engine/media/movie.js";
import { createMusicPolicy } from "../engine/media/music.js";
import { createTvPolicy } from "../engine/media/tv.js";
import type { Rating } from "../engine/types.js";
import type { DecisionInput, DecisionQuality } from "../decisions.js";
import { parseReleaseName } from "../parser/index.js";
import { infoHashOf } from "../search/index.js";
import type { Settings } from "../settings/specs.js";
import {
  MEDIA_CATEGORY_ROOT,
  movieCandidateOf,
  movieReleaseYearOf,
  musicCandidateOf,
  tvCandidateOf,
} from "./acquire-match.js";
import { qualityOfRating, ratingDecisionScore } from "./rating.js";

const MEDIA_ROOT_ORDER: readonly MediaType[] = ["movie", "tv", "music"];

/** The media family a release's canonical categories name, if any. */
export function mediaTypeFromCategories(categories: readonly number[]): MediaType | null {
  for (const mediaType of MEDIA_ROOT_ORDER) {
    if (categories.some((id) => categoryRootOf(id) === MEDIA_CATEGORY_ROOT[mediaType])) {
      return mediaType;
    }
  }
  return null;
}

export interface ManualGrabTarget {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
}

/**
 * The subject a manual decision names for a release from a generic search.
 *
 * The id is derived from the indexer reference rather than the raw guid, which
 * some sites publish as a private URL. A release whose title cannot be parsed
 * has no safe subject and returns null: guessing one would file the wrong name
 * in the library.
 */
export function manualTargetForRelease(input: {
  readonly release: Pick<Release, "title" | "categories">;
  readonly mediaType?: MediaType;
  readonly indexerId: string;
  readonly guid: string;
  readonly now?: string;
}): ManualGrabTarget | null {
  const mediaType = input.mediaType ?? mediaTypeFromCategories(input.release.categories);
  if (mediaType === null) return null;
  const parsed = parseReleaseName(
    input.release.title,
    input.now === undefined ? {} : { now: new Date(input.now) },
  );
  const title = parsed.ok ? parsed.release.title.trim() : "";
  if (title.length === 0) return null;
  const year = parsed.ok
    ? parsed.release.year ?? movieReleaseYearOf(input.release.title)
    : movieReleaseYearOf(input.release.title);
  const digest = createHash("sha256")
    .update(`${input.indexerId}\u0000${input.guid}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  const subjectId = `manual:${digest}`;
  if (mediaType === "movie") {
    return {
      mediaType,
      subjectKind: "movie",
      subjectId,
      subjectName: year === null ? title : `${title} (${year})`,
    };
  }
  if (mediaType === "tv") {
    return { mediaType, subjectKind: "series", subjectId, subjectName: title };
  }
  return { mediaType, subjectKind: "release", subjectId, subjectName: title };
}

function rateRelease(
  mediaType: MediaType,
  release: Release,
  settings: Settings,
): {
  quality: DecisionQuality;
  components: Record<string, number> | null;
  score: number | null;
} {
  let rating: Rating;
  if (mediaType === "movie") rating = createMoviePolicy().rate(movieCandidateOf(release));
  else if (mediaType === "tv") rating = createTvPolicy().rate(tvCandidateOf(release));
  else rating = createMusicPolicy().rate(musicCandidateOf(release));
  return { quality: qualityOfRating(rating), ...ratingDecisionScore(rating, settings) };
}

export interface ManualApprovedDecisionInput {
  readonly target: ManualGrabTarget;
  readonly release: Release;
  readonly indexerId: string;
  readonly guid: string;
  readonly now: string;
  readonly reason: string;
  readonly settings: Settings;
  readonly runId?: string | null;
}

/**
 * The approved decision a manual send links, so the importer can place it.
 *
 * It carries the same quality provenance the automatic decision would, because
 * naming and upgrade comparison read those fields from the decision.
 */
export function manualApprovedDecision(input: ManualApprovedDecisionInput): DecisionInput {
  const rating = rateRelease(input.target.mediaType, input.release, input.settings);
  return {
    at: input.now,
    mediaType: input.target.mediaType,
    subjectKind: input.target.subjectKind,
    subjectId: input.target.subjectId,
    subjectName: input.target.subjectName,
    action: ACTION.grab,
    outcome: OUTCOME.approved,
    reason: input.reason,
    runId: input.runId ?? null,
    release: {
      indexerId: input.indexerId,
      guid: input.guid,
      infoHash: infoHashOf(input.release),
      sizeBytes: input.release.sizeBytes,
    },
    quality: rating.quality,
    components: rating.components,
    score: rating.score,
  };
}
