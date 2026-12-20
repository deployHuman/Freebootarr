/**
 * The album rungs of the identification ladder: a folder is one album, and the
 * rung that decides it is the release id in its tags, a MusicBrainz release
 * whose tracks match, a fingerprint or the folder shape.
 */

import path from "node:path";

import { asciiSlug, displaySafe, foldKey } from "../text/names.js";
import { discFolderNumber } from "./name-facts.js";
import { musicBrainzIds } from "./tags.js";
import type { MusicFolderFacts } from "./name-facts.js";
import type { ScanSubject } from "./scan-types.js";
import type { ExternalMatch, FileFacts, GroupMatch, IdentifyOptions } from "./identify-types.js";

/**
 * The folder that identifies one album: its parent, or the grandparent when the
 * parent is a disc folder (`Disc 1`, `CD2`), so a multi-disc release groups as
 * one album rather than one per disc.
 *
 * Exported because the scan needs the same key to decide how to cut a walk into
 * batches. Two definitions of "which album is this file in" would be two
 * answers to the same question, and the second one is always the stale one.
 */
export function albumFolderOf(file: string): string {
  const parent = path.dirname(file);
  return discFolderNumber(path.basename(parent)) === null ? parent : path.dirname(parent);
}

function relativeAlbumOf(root: string, file: string): string {
  const relative = path.relative(root, albumFolderOf(file));
  return relative === "" ? path.basename(root) : relative;
}

function musicSubject(
  folder: MusicFolderFacts,
  relativeAlbum: string,
  releaseId: string | null,
  albumName: string | null,
): ScanSubject {
  const name = displaySafe(albumName ?? folder.album ?? relativeAlbum);
  return {
    kind: "release",
    id: releaseId ?? `folder:${asciiSlug(relativeAlbum)}`,
    name: name.length === 0 ? relativeAlbum : name,
  };
}

function compareDurations(
  files: readonly FileFacts[],
  tracks: readonly (number | null)[],
  toleranceMs: number,
): { readonly count: boolean; readonly durations: boolean } {
  if (files.length !== tracks.length) return { count: false, durations: false };
  const fileDurations = files.map((facts) => facts.audio?.durationMs ?? null);
  if (fileDurations.some((value) => value === null) || tracks.some((value) => value === null)) {
    return { count: true, durations: false };
  }
  const left = [...(fileDurations as number[])].sort((a, b) => a - b);
  const right = [...(tracks as number[])].sort((a, b) => a - b);
  return {
    count: true,
    durations: left.every(
      (value, index) => Math.abs(value - (right[index] ?? 0)) <= toleranceMs,
    ),
  };
}

export interface Budget {
  remaining: number;
}

export async function musicGroupMatch(
  group: readonly FileFacts[],
  options: IdentifyOptions,
  budget: Budget,
): Promise<GroupMatch> {  const first = group[0];
  if (first === undefined || first.folder === null) {
    return { confidence: "unmatched", rung: null, subject: null, reason: "empty-group" };
  }
  const folder = first.folder;
  const relativeAlbum = relativeAlbumOf(options.root, first.file.path);

  const external = group
    .map((facts) => options.external?.get(facts.file.path))
    .filter((match): match is ExternalMatch => match !== undefined);
  if (external.length > 0) {
    const ids = new Set(external.map((match) => match.subject.id));
    if (ids.size > 1) {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: "external-disagreement",
      };
    }
    const match = external[0];
    if (match === undefined) {
      return { confidence: "unmatched", rung: null, subject: null, reason: "external-disagreement" };
    }
    return {
      confidence: "confirmed",
      rung: 1,
      subject: match.subject,
      reason: match.reason,
    };
  }

  const tagged = group
    .map((facts) => musicBrainzIds(facts.tags))
    .find((ids) => ids.release !== null);
  if (tagged?.release !== undefined && tagged.release !== null) {
    return {
      confidence: "confirmed",
      rung: 1,
      subject: musicSubject(folder, relativeAlbum, tagged.release, first.tags.ALBUM ?? folder.album),
      reason: "musicbrainz-release-id",
    };
  }

  let confirmed: GroupMatch | null = null;
  let confirmedCount = 0;
  let countOnly = false;
  if (
    options.lookup !== undefined &&
    budget.remaining > 0 &&
    folder.album !== null &&
    folder.albumArtist !== null
  ) {
    // A provider that is rate-limited or awake at 3 a.m. answers this call with
    // an error, and a library of a few hundred albums reaches that limit by
    // design. It is one album's rung that is unavailable, not the scan: the
    // lower rungs already have an answer, and failing the walk would throw away
    // everything already recorded to report something the operator cannot act
    // on any faster than waiting.
    const hits = await options.lookup
      .search({
        artist: folder.albumArtist,
        album: folder.album,
        limit: options.lookupCandidates,
      })
      .catch(() => []);
    for (const hit of hits.slice(0, options.lookupCandidates)) {
      if (budget.remaining <= 0) break;
      budget.remaining -= 1;
      let tracks;
      try {
        tracks = await options.lookup.tracks(hit.id);
      } catch {
        continue;
      }
      if (tracks === null) continue;
      const comparison = compareDurations(
        group,
        tracks.durationsMs,
        options.trackDurationToleranceMs,
      );
      if (comparison.count && comparison.durations) {
        confirmedCount += 1;
        confirmed ??= {
          confidence: "confirmed",
          rung: 4,
          subject: {
            kind: "release",
            id: hit.id,
            name: displaySafe(tracks.title),
          },
          reason: "track-count-and-durations",
        };
      } else if (comparison.count) {
        countOnly = true;
      }
    }
  }

  if (confirmed !== null) {
    return confirmedCount === 1
      ? confirmed
      : {
          confidence: "unmatched",
          rung: null,
          subject: null,
          reason: "ambiguous-release-match",
        };
  }
  if (countOnly) {
    return {
      confidence: "possible",
      rung: 4,
      subject: musicSubject(folder, relativeAlbum, null, folder.album),
      reason: "track-count-only",
    };
  }

  if (options.fingerprintEnabled && options.fingerprint !== undefined) {
    const fingerprint = await options.fingerprint(
      group.map((facts) => facts.file.path),
      options.signal,
    );
    if (fingerprint.subject !== null) {
      return {
        confidence: fingerprint.confidence,
        rung: fingerprint.rung,
        subject: fingerprint.subject,
        reason: fingerprint.reason,
      };
    }
    // Only "no match" falls through to the weaker folder signal. An
    // unavailable rung is named by the scan, never hidden behind rung 3.
    if (fingerprint.reason !== "fingerprint-no-match") {
      return {
        confidence: "unmatched",
        rung: null,
        subject: null,
        reason: fingerprint.reason,
      };
    }
  }

  if (folder.album !== null && folder.albumArtist !== null) {
    return {
      confidence: "possible",
      rung: 3,
      subject: musicSubject(folder, relativeAlbum, null, folder.album),
      reason: "folder-shape",
    };
  }

  return {
    confidence: "unmatched",
    rung: null,
    subject: null,
    reason: folder.album === null ? "no-album-folder" : "no-album-artist",
  };
}

/** The album key a file belongs to, exported so the scan can group warnings. */
export function albumKeyOf(file: string): string {
  return foldKey(albumFolderOf(file));
}
