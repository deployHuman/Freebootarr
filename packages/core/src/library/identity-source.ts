/**
 * A read-only identity source: what another app already worked out.
 *
 * A person who has run Lidarr over the same files has already paid for the
 * matching. Its API exposes a track file's path and its album's MusicBrainz
 * release id, so the scan can treat that record as a confirmed rung-1 answer
 * without fingerprinting or re-parsing a single name. Nothing here writes to
 * Lidarr; it is four GETs per artist at most, bounded and concurrent.
 *
 * This is an import source only: Lidarr is replaced by this app, so it is read
 * over HTTP and never through its database, a shared volume or a bind mount.
 *
 * Paths are matched by their **relative** path under Lidarr's root folder. The
 * two containers routinely mount the same bytes at different prefixes
 * (`/music` there, `/mnt/nas/Musik` here), and an absolute comparison would
 * find nothing. A file outside every Lidarr root stays unmapped and is counted.
 *
 * The source is optional. Without a URL and key the scan runs its own ladder;
 * with them, a failure is a warning and an empty answer, never a failed scan.
 */

import { trimmedText } from "../text/values.js";
import { isRecord } from "../json.js";
import { mapBounded } from "../concurrency.js";
import { createHttpClient, type HttpClient } from "../http/index.js";
import type { MediaType } from "../domain.js";
import type { ScanSubject } from "./scan-types.js";

export interface ExternalIdentity {
  /** Relative to the source app's root folder, with `/` separators. */
  readonly relativePath: string;
  readonly mediaType: MediaType;
  readonly subject: ScanSubject;
  readonly reason: string;
}

export interface IdentitySourceResult {
  readonly entries: readonly ExternalIdentity[];
  readonly warnings: readonly string[];
  readonly stats: {
    readonly artists: number;
    readonly trackFiles: number;
    readonly unmapped: number;
  };
}

export interface IdentitySource {
  load(): Promise<IdentitySourceResult>;
}

export interface LidarrIdentitySourceOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly concurrency: number;
  readonly maxArtists: number;
  readonly timeoutMs: number;
  readonly fetch?: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
}

interface LidarrRootFolder {
  readonly path: string;
}

interface LidarrArtist {
  readonly id: number;
  readonly artistName: string;
  readonly path: string;
}

interface LidarrRelease {
  readonly foreignReleaseId: string;
  readonly title: string;
  readonly monitored: boolean;
}

interface LidarrAlbum {
  readonly id: number;
  readonly title: string;
  readonly foreignAlbumId: string | null;
  readonly releases: readonly LidarrRelease[];
}

interface LidarrTrackFile {
  readonly albumId: number;
  readonly path: string;
}

export function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseRoots(payload: unknown): LidarrRootFolder[] {
  if (!Array.isArray(payload)) return [];
  return payload
    .filter(isRecord)
    .map((row) => trimmedText(row.path))
    .filter((root) => root.length > 0)
    .map((root) => ({ path: root.replace(/\/+$/, "") }));
}

function parseArtists(payload: unknown, max: number): LidarrArtist[] {
  if (!Array.isArray(payload)) return [];
  const out: LidarrArtist[] = [];
  for (const row of payload) {
    if (!isRecord(row)) continue;
    const id = numberValue(row.id);
    if (id === null || !Number.isInteger(id) || id < 1) continue;
    out.push({
      id,
      artistName: trimmedText(row.artistName) || `artist ${id}`,
      path: trimmedText(row.path),
    });
    if (out.length >= max) break;
  }
  return out;
}

function parseAlbums(payload: unknown): LidarrAlbum[] {
  if (!Array.isArray(payload)) return [];
  return payload.filter(isRecord).flatMap((row) => {
    const id = numberValue(row.id);
    if (id === null || !Number.isInteger(id)) return [];
    const releases: LidarrRelease[] = Array.isArray(row.releases)
      ? row.releases.filter(isRecord).flatMap((release) => {
          const foreignReleaseId = trimmedText(release.foreignReleaseId);
          if (foreignReleaseId.length === 0) return [];
          return [
            {
              foreignReleaseId,
              title: trimmedText(release.title),
              monitored: release.monitored === true,
            },
          ];
        })
      : [];
    return [
      {
        id,
        title: trimmedText(row.title),
        foreignAlbumId: trimmedText(row.foreignAlbumId) || null,
        releases,
      },
    ];
  });
}

function parseTrackFiles(payload: unknown): LidarrTrackFile[] {
  if (!Array.isArray(payload)) return [];
  return payload.filter(isRecord).flatMap((row) => {
    const albumId = numberValue(row.albumId);
    const file = trimmedText(row.path);
    if (albumId === null || !Number.isInteger(albumId) || file.length === 0) return [];
    return [{ albumId, path: file }];
  });
}

/** The relative path under the longest matching root, or null. */
export function relativeToRoot(
  roots: readonly string[],
  file: string,
): string | null {
  const normal = file.replace(/\\/g, "/");
  let best: string | null = null;
  for (const root of roots) {
    const prefix = root.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normal === prefix) continue;
    if (!normal.startsWith(`${prefix}/`)) continue;
    const relative = normal.slice(prefix.length + 1);
    if (relative.length === 0) continue;
    if (best === null || relative.length < best.length) best = relative;
  }
  return best;
}

function subjectOf(album: LidarrAlbum, artistName: string): ScanSubject | null {
  const chosen =
    album.releases.find((release) => release.monitored) ??
    album.releases[0] ??
    null;
  if (chosen === null) return null;
  const name = trimmedText(album.title) || chosen.title || artistName;
  return {
    kind: "release",
    id: chosen.foreignReleaseId,
    name,
  };
}

export function createLidarrIdentitySource(
  options: LidarrIdentitySourceOptions,
): IdentitySource {
  const base = options.baseUrl.replace(/\/+$/, "");
  const http: HttpClient = createHttpClient({
    baseUrl: `${base}/api/v1/`,
    headers: { "X-Api-Key": options.apiKey },
    timeoutMs: options.timeoutMs,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    retries: 0,
  });

  return {
    async load(): Promise<IdentitySourceResult> {
      const warnings: string[] = [];
      let roots: LidarrRootFolder[] = [];
      let artists: LidarrArtist[] = [];
      try {
        roots = parseRoots(await http.getJson("rootfolder"));
        artists = parseArtists(await http.getJson("artist"), options.maxArtists);
      } catch (error) {
        return {
          entries: [],
          warnings: [
            `lidarr-unavailable: ${error instanceof Error ? error.message : String(error)}`,
          ],
          stats: { artists: 0, trackFiles: 0, unmapped: 0 },
        };
      }
      if (roots.length === 0) {
        return {
          entries: [],
          warnings: ["lidarr-unavailable: the app reports no root folders"],
          stats: { artists: artists.length, trackFiles: 0, unmapped: 0 },
        };
      }

      const rootPaths = roots.map((root) => root.path);
      let unmapped = 0;
      const perArtist = await mapBounded(artists, options.concurrency, async (artist) => {
        const [albumPayload, trackPayload] = await Promise.all([
          http.getJson(`album?artistId=${artist.id}`),
          http.getJson(`trackfile?artistId=${artist.id}`),
        ]).catch((error: unknown) => {
          warnings.push(
            `lidarr-read-failed: artist ${artist.id} (${artist.artistName}): ` +
              `${error instanceof Error ? error.message : String(error)}`,
          );
          return [null, null] as const;
        });
        if (albumPayload === null) return [];
        const albums = new Map(
          parseAlbums(albumPayload).map((album) => [album.id, album] as const),
        );
        const entries: ExternalIdentity[] = [];
        for (const file of parseTrackFiles(trackPayload)) {
          const relativePath = relativeToRoot(rootPaths, file.path);
          const album = albums.get(file.albumId);
          if (relativePath === null || album === undefined) {
            unmapped += 1;
            continue;
          }
          const subject = subjectOf(album, artist.artistName);
          if (subject === null) {
            unmapped += 1;
            continue;
          }
          entries.push({
            relativePath,
            mediaType: "music",
            subject,
            reason: "lidarr-trackfile",
          });
        }
        return entries;
      });

      const entries = perArtist.flat();
      return {
        entries,
        warnings:
          artists.length >= options.maxArtists
            ? [
                ...warnings,
                `lidarr-truncated: the ${options.maxArtists}-artist cap was reached`,
              ]
            : warnings,
        stats: {
          artists: artists.length,
          trackFiles: entries.length + unmapped,
          unmapped,
        },
      };
    },
  };
}
