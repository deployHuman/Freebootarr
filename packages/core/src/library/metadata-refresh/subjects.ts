/**
 * Subject selection and planning for the metadata refresh: which groups become
 * one refresh subject, and whether a subject still needs a refresh.
 */

import { catalogKeyOf, type CatalogGroup, type SubjectMetadataRecord } from "../catalog.js";
import { seasonNumbersFromFiles } from "../episode-files.js";
import {
  needsEpisodeEnrichment,
  type MetadataRefreshSubject,
} from "../metadata-refresh-facts.js";
import type { MetadataRefreshOptions } from "./types.js";

export type SubjectRefreshPlan =
  | {
      readonly skip: true;
      readonly existing: SubjectMetadataRecord;
      readonly wantedSeasons: ReadonlySet<number>;
    }
  | {
      readonly skip: false;
      readonly existing: SubjectMetadataRecord | null;
      readonly wantedSeasons: ReadonlySet<number>;
    };

export function planSubjectRefresh(
  subject: MetadataRefreshSubject,
  existing: SubjectMetadataRecord | null,
  options: MetadataRefreshOptions,
  includeEpisodesForTv: boolean,
): SubjectRefreshPlan {
  // A screen record from before rich details existed still needs one refresh
  // even when its basic local fields were complete.
  const screenWithoutDetails =
    subject.mediaType !== "music" && (existing?.details ?? null) === null;
  const wantedSeasons =
    includeEpisodesForTv && subject.mediaType === "tv"
      ? seasonNumbersFromFiles(subject.files)
      : new Set<number>();
  const episodesMissing =
    includeEpisodesForTv &&
    subject.mediaType === "tv" &&
    (existing?.details ?? null) !== null &&
    needsEpisodeEnrichment(existing?.details?.seasons ?? [], wantedSeasons);
  if (
    !options.force &&
    existing !== null &&
    (existing.state === "local" || existing.state === "online") &&
    !screenWithoutDetails &&
    !episodesMissing
  ) {
    return { skip: true, existing, wantedSeasons };
  }
  return { skip: false, existing, wantedSeasons };
}

/** A group's canonical refresh subject; exported so a caller builds the same key. */
export function refreshSubjectOf(
  group: CatalogGroup,
  files: readonly string[],
): MetadataRefreshSubject {
  const catalogKey = catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId);
  const tv = group.mediaType === "tv";
  const subjectId = tv ? catalogKey.slice("tv:series:".length) : group.subjectId;
  return {
    catalogKey,
    mediaType: group.mediaType,
    subjectKind: tv ? "series" : group.subjectKind,
    subjectId,
    name: group.subjectName,
    files,
    lastAddedAt: group.lastAddedAt,
  };
}

/**
 * Build one subject per title. A TV show is several episode groups in the
 * placement ledger; the first one provides the name and the rest are skipped.
 */
export function refreshSubjectsFromGroups(
  groups: readonly CatalogGroup[],
  filesFor: (group: CatalogGroup) => readonly string[],
  limit: number,
  options: {
    readonly catalogKeys?: readonly string[] | undefined;
    readonly offset?: number | undefined;
  } = {},
): MetadataRefreshSubject[] {
  const wanted =
    options.catalogKeys === undefined ? null : new Set(options.catalogKeys);
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const subjects: MetadataRefreshSubject[] = [];
  const seen = new Set<string>();
  let matched = 0;
  for (const group of groups) {
    const key = catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId);
    if (seen.has(key)) continue;
    if (wanted !== null && !wanted.has(key)) continue;
    seen.add(key);
    if (matched < offset) {
      matched += 1;
      continue;
    }
    const files = filesFor(group);
    if (files.length === 0) continue;
    matched += 1;
    subjects.push(refreshSubjectOf(group, files));
    if (subjects.length >= limit) break;
  }
  return subjects;
}
