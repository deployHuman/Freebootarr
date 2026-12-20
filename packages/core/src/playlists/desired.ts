/**
 * What each playlist should contain, read from Freebootarr's own ledger.
 *
 * Everything here comes from local facts — the library ledger's import rows,
 * the discovery-addition table and the music-enrichment queue — never from a
 * media server's DateCreated. A library scan re-stamps every item's creation
 * time, which would make a year of old music look "new this month".
 */

import path from "node:path";
import { isAudioFile } from "../library/music-enrich-facts.js";
import { libraryRootFor } from "../media/index.js";
import {
  selectImportedMusic,
  type ImportedMusicRow,
} from "../persist/media-playlists.js";
import type { Settings } from "../settings.js";
import type { PlaylistPeriod } from "./period.js";

export interface PlaylistAlbumBlueprint {
  /** Stable grouping key: the catalog subject id. */
  readonly key: string;
  readonly subjectId: string;
  /** Release title, as searchable on a media server. */
  readonly title: string;
  readonly artist: string | null;
  /** Album folder relative to the music root; null when files straddle roots. */
  readonly albumDirectory: string | null;
  /** Provider ids that identify the release (MusicBrainz release MBID). */
  readonly releaseIds: readonly string[];
  /** Track files relative to the music root, sorted by name (disc/track prefix order). */
  readonly files: readonly string[];
  readonly firstImportedAt: string;
}

export interface PlaylistSources {
  readonly newThisMonth: readonly PlaylistAlbumBlueprint[];
  readonly discoveryMonth: readonly PlaylistAlbumBlueprint[];
}

function normaliseText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Split `Artist — Release` into the two searchable halves. */
function splitSubjectName(subjectName: string): { artist: string | null; title: string } {
  const parts = subjectName.split(/\s+[—–-]\s+/);
  if (parts.length < 2) return { artist: null, title: normaliseText(subjectName) };
  const artist = normaliseText(parts[0] ?? "");
  const title = normaliseText(parts.slice(1).join(" — "));
  return {
    artist: artist.length > 0 ? artist : null,
    title: title.length > 0 ? subjectName : title,
  };
}

/** Strip a trailing `CD1` / `Disc 2` folder so multi-disc files share one album directory. */
function stripDiscFolder(directory: string): string {
  let current = directory.replace(/\/+$/, "");
  for (;;) {
    const match = /^(.*?)(?:\/|^)(?:cd|disc|disk)[ _.-]?\d+$/i.exec(current);
    if (match === null) return current;
    current = match[1] ?? "";
  }
}

function commonDirectory(files: readonly string[]): string | null {
  if (files.length === 0) return null;
  const directories = files.map((file) => file.split("/").slice(0, -1));
  const first = directories[0] ?? [];
  let shared = 0;
  while (
    shared < first.length &&
    directories.every((parts) => parts.length > shared && parts[shared] === first[shared])
  ) {
    shared += 1;
  }
  const directory = stripDiscFolder(first.slice(0, shared).join("/"));
  return directory.length > 0 ? directory : null;
}

function folderTitle(albumDirectory: string | null): string | null {
  if (albumDirectory === null) return null;
  const segment = albumDirectory.split("/").at(-1) ?? "";
  const title = normaliseText(segment.replace(/\s*\(\d{4}\)\s*$/, ""));
  return title.length > 0 ? title : null;
}

function folderArtist(albumDirectory: string | null): string | null {
  if (albumDirectory === null) return null;
  const segments = albumDirectory.split("/");
  if (segments.length < 2) return null;
  const artist = normaliseText(segments[segments.length - 2] ?? "");
  return artist.length > 0 ? artist : null;
}

function relativeInside(root: string, filePath: string): string | null {
  if (root.length === 0) return null;
  const relative = path.relative(path.resolve(root), path.resolve(filePath));
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join("/");
}

function blueprintGroups(
  rows: readonly ImportedMusicRow[],
  root: string,
): PlaylistAlbumBlueprint[] {
  const groups = new Map<
    string,
    {
      subjectId: string;
      subjectName: string;
      files: { relative: string; recordedAt: string }[];
      releaseIds: Set<string>;
    }
  >();
  for (const row of rows) {
    if (!isAudioFile(row.path)) continue;
    const relative = relativeInside(root, row.path);
    if (relative === null) continue;
    let group = groups.get(row.subjectId);
    if (group === undefined) {
      group = {
        subjectId: row.subjectId,
        subjectName: row.subjectName,
        files: [],
        releaseIds: new Set<string>(),
      };
      groups.set(row.subjectId, group);
    }
    if (!group.files.some((entry) => entry.relative === relative)) {
      group.files.push({ relative, recordedAt: row.recordedAt });
    }
    if (row.releaseMbid !== null && row.releaseMbid.trim().length > 0) {
      group.releaseIds.add(row.releaseMbid.trim());
    }
  }

  const blueprints: PlaylistAlbumBlueprint[] = [];
  for (const group of groups.values()) {
    const sorted = [...group.files].sort((left, right) => left.relative.localeCompare(right.relative));
    const files = sorted.map((entry) => entry.relative);
    const firstImportedAt = sorted.reduce(
      (earliest, entry) => (entry.recordedAt < earliest ? entry.recordedAt : earliest),
      sorted[0]?.recordedAt ?? "",
    );
    const albumDirectory = commonDirectory(files);
    const fromSubject = splitSubjectName(group.subjectName);
    const title = folderTitle(albumDirectory) ?? fromSubject.title;
    const artist = fromSubject.artist ?? folderArtist(albumDirectory);
    blueprints.push({
      key: group.subjectId,
      subjectId: group.subjectId,
      title,
      artist,
      albumDirectory,
      releaseIds: [...group.releaseIds].sort(),
      files,
      firstImportedAt,
    });
  }
  return blueprints.sort((left, right) => {
    const byImport = left.firstImportedAt.localeCompare(right.firstImportedAt);
    if (byImport !== 0) return byImport;
    return left.title.localeCompare(right.title);
  });
}

export function buildPlaylistSources(
  settings: Settings,
  period: PlaylistPeriod,
): PlaylistSources {
  const root = libraryRootFor("music", settings);
  const all = selectImportedMusic({
    from: period.start,
    to: period.end,
    discoveryOnly: false,
  });
  const discovery = selectImportedMusic({
    from: period.start,
    to: period.end,
    discoveryOnly: true,
  });
  return {
    newThisMonth: blueprintGroups(all, root),
    discoveryMonth: blueprintGroups(discovery, root),
  };
}
