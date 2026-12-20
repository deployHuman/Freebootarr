/**
 * Pure helpers for the playlist sync: owner resolution, track matching and the
 * small report shapes. Nothing here touches the network or a database.
 */

import { normalisePortablePath } from "../text/index.js";
import { IntegrationError } from "../integrations/errors.js";
import type {
  MediaAlbumMatch,
  MediaPlaylist,
  MediaServerUser,
} from "../integrations/media-server.js";
import type { Settings } from "../settings.js";
import type { buildPlaylistSources } from "./desired.js";
import { renderPlaylistName, validatePlaylistName, type PlaylistPeriod } from "./period.js";
import type {
  MediaPlaylistIntegration,
  MediaPlaylistIntegrationReportView,
  MediaPlaylistSyncItemView,
  MediaPlaylistsSyncTotals,
  PlaylistSpec,
  ResolvedOwner,
} from "./sync-types.js";
import { PLAYLIST_ACTION, PLAYLIST_STATUS, type MediaPlaylistAction } from "./vocabulary.js";

function sameAccountId(left: string, right: string): boolean {
  return left.replaceAll("-", "").toLowerCase() === right.replaceAll("-", "").toLowerCase();
}

export async function resolveOwner(
  integration: MediaPlaylistIntegration,
  users: readonly MediaServerUser[] | null,
): Promise<ResolvedOwner> {
  const configured = integration.playlistUserId?.trim() ?? "";
  if (configured.length > 0) {
    if (users === null) return { userId: configured, name: null, source: "setting" };
    const match = users.find(
      (user) =>
        sameAccountId(user.id, configured) ||
        user.name.toLowerCase() === configured.toLowerCase(),
    );
    if (match === undefined) {
      throw new IntegrationError(
        "invalid",
        `playlist owner "${configured}" is not an account on ${integration.name}`,
      );
    }
    return { userId: match.id, name: match.name, source: "setting" };
  }
  if (users === null) {
    throw new IntegrationError(
      "invalid",
      `${integration.name} does not list its accounts; set the playlist owner on the integration`,
    );
  }
  if (users.length === 0) {
    throw new IntegrationError("invalid", `${integration.name} reports no accounts`);
  }
  const administrator = users.find((user) => user.isAdministrator === true);
  if (administrator !== undefined) {
    return { userId: administrator.id, name: administrator.name, source: "administrator" };
  }
  if (users.length === 1) {
    const only = users[0] as MediaServerUser;
    return { userId: only.id, name: only.name, source: "single-user" };
  }
  throw new IntegrationError(
    "invalid",
    `${integration.name} reports no administrator account; set the playlist owner on the integration`,
  );
}

function trackMatchesPath(serverPath: string | null, relativeFile: string): boolean {
  if (serverPath === null) return false;
  const server = normalisePortablePath(serverPath);
  const relative = normalisePortablePath(relativeFile);
  return server === relative || server.endsWith(`/${relative}`);
}

export function matchAlbumTracks(
  files: readonly string[],
  tracks: MediaAlbumMatch["tracks"],
): { itemIds: string[]; unmatchedFiles: number } {
  const used = new Set<string>();
  const itemIds: string[] = [];
  let unmatchedFiles = 0;
  for (const file of files) {
    const exact = tracks.find(
      (track) => !used.has(track.itemId) && trackMatchesPath(track.path, file),
    );
    const insensitive =
      exact ??
      tracks.find(
        (track) =>
          !used.has(track.itemId) &&
          track.path !== null &&
          trackMatchesPath(track.path.toLowerCase(), file.toLowerCase()),
      );
    if (insensitive === undefined) {
      unmatchedFiles += 1;
      continue;
    }
    used.add(insensitive.itemId);
    itemIds.push(insensitive.itemId);
  }
  return { itemIds, unmatchedFiles };
}

/** A real server playlist, not an `.m3u` file the server lists as a playlist. */
export function isAdoptablePlaylist(playlist: MediaPlaylist): boolean {
  const path = playlist.path?.toLowerCase() ?? "";
  if (path.endsWith(".m3u") || path.endsWith(".m3u8") || path.endsWith(".pls")) return false;
  if (playlist.mediaType === null) return true;
  const mediaType = playlist.mediaType.toLowerCase();
  return mediaType === "audio" || mediaType === "mixed";
}

export function buildSpecs(
  settings: Settings,
  period: PlaylistPeriod,
  sources: ReturnType<typeof buildPlaylistSources>,
): PlaylistSpec[] {
  const specs: PlaylistSpec[] = [];
  if (settings.playlists.new_this_month_enabled) {
    const name = settings.playlists.new_this_month_name.trim();
    const problem = validatePlaylistName(name);
    if (problem !== null) throw new RangeError(`new_this_month_name: ${problem}`);
    specs.push({
      kind: "new_this_month",
      period: "rolling",
      name,
      blueprints: sources.newThisMonth,
      createWhenEmpty: true,
    });
  }
  if (settings.playlists.discovery_enabled) {
    specs.push({
      kind: "discovery_month",
      period: period.key,
      name: renderPlaylistName(settings.playlists.discovery_name_template, period),
      blueprints: sources.discoveryMonth,
      createWhenEmpty: false,
    });
  }
  return specs;
}

export function emptyItem(
  spec: Pick<PlaylistSpec, "kind" | "period" | "name">,
  action: MediaPlaylistAction,
  overrides: Partial<MediaPlaylistSyncItemView> = {},
): MediaPlaylistSyncItemView {
  return {
    kind: spec.kind,
    period: spec.period,
    name: spec.name,
    action,
    remotePlaylistId: null,
    desiredCount: 0,
    currentCount: 0,
    addCount: 0,
    removeCount: 0,
    pendingAlbums: 0,
    pendingFiles: 0,
    message: null,
    ...overrides,
  };
}

export function totalsOf(
  reports: readonly MediaPlaylistIntegrationReportView[],
): MediaPlaylistsSyncTotals {
  const totals: MediaPlaylistsSyncTotals = {
    integrations: reports.length,
    created: 0,
    updated: 0,
    deleted: 0,
    unchanged: 0,
    pendingAlbums: 0,
    pendingFiles: 0,
    errors: 0,
  };
  for (const report of reports) {
    if (report.status === PLAYLIST_STATUS.error) totals.errors += 1;
    for (const item of report.playlists) {
      if (item.action === PLAYLIST_ACTION.create) totals.created += 1;
      else if (item.action === PLAYLIST_ACTION.update) totals.updated += 1;
      else if (item.action === PLAYLIST_ACTION.delete) totals.deleted += 1;
      else if (item.action === PLAYLIST_ACTION.unchanged) totals.unchanged += 1;
      else if (item.action === PLAYLIST_ACTION.error) totals.errors += 1;
      totals.pendingAlbums += item.pendingAlbums;
      totals.pendingFiles += item.pendingFiles;
    }
  }
  return totals;
}
