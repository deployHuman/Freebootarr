/**
 * Applying one playlist spec to one media server: resolve the albums, diff the
 * server's entries and apply the minimum change. Extracted from the sync
 * orchestration so the engine's per-playlist work and its per-integration loop
 * stay readable on their own.
 */

import { messageOf } from "../errors.js";
import type {
  MediaAlbumMatch,
  MediaPlaylist,
  MediaPlaylistEntry,
  MediaPlaylistPort,
} from "../integrations/media-server.js";
import type { Logger } from "../logs/logger.js";
import {
  deleteMediaPlaylistRow,
  selectMediaPlaylist,
  upsertMediaPlaylist,
  type MediaPlaylistRow,
} from "../persist/media-playlists.js";
import type { Settings } from "../settings.js";
import { planPlaylistDiff } from "./diff.js";
import { shiftPeriodKey, type PlaylistPeriod } from "./period.js";
import { emptyItem, isAdoptablePlaylist, matchAlbumTracks } from "./sync-helpers.js";
import type {
  MediaPlaylistSyncItemView,
  PlaylistSpec,
  ResolvedOwner,
} from "./sync-types.js";
import { PLAYLIST_ACTION, type MediaPlaylistAction } from "./vocabulary.js";

/** Everything one integration's playlist work needs, resolved once per run. */
export interface PlaylistApplyContext {
  readonly integrationId: string;
  readonly playlists: MediaPlaylistPort;
  readonly owner: ResolvedOwner;
  /** The server's playlists as listed for this run. */
  readonly remote: readonly MediaPlaylist[];
  readonly byId: ReadonlyMap<string, MediaPlaylist>;
  readonly managedIds: ReadonlySet<string>;
  readonly matchCache: Map<string, MediaAlbumMatch | null>;
  readonly dryRun: boolean;
  readonly nowIso: string;
  readonly signal: AbortSignal | undefined;
  readonly logger: Pick<Logger, "info" | "warn" | "error"> | undefined;
}

export async function applyPlaylistSpec(
  context: PlaylistApplyContext,
  spec: PlaylistSpec,
): Promise<MediaPlaylistSyncItemView> {
  const { integrationId, playlists, owner, byId, managedIds, matchCache, dryRun, nowIso } =
    context;
  const tracked = selectMediaPlaylist(integrationId, spec.kind, spec.period);
  let pendingAlbums = 0;
  let pendingFiles = 0;
  let desiredCount = 0;

  try {
    if (spec.blueprints.length === 0 && !spec.createWhenEmpty && tracked === null) {
      return emptyItem(spec, PLAYLIST_ACTION.skipped, {
        message: "no discovery imports for this month yet",
      });
    }

    const desiredItemIds: string[] = [];
    const desiredSeen = new Set<string>();
    for (const blueprint of spec.blueprints) {
      if (context.signal?.aborted === true) throw new Error("media playlist sync aborted");
      let match = matchCache.get(blueprint.key);
      if (match === undefined) {
        match = await playlists.findAlbum(owner.userId, {
          title: blueprint.title,
          artist: blueprint.artist,
          albumDirectory: blueprint.albumDirectory,
          releaseIds: blueprint.releaseIds,
        });
        matchCache.set(blueprint.key, match);
      }
      if (match === null) {
        pendingAlbums += 1;
        pendingFiles += blueprint.files.length;
        continue;
      }
      const matched = matchAlbumTracks(blueprint.files, match.tracks);
      if (matched.itemIds.length === 0) {
        pendingAlbums += 1;
        pendingFiles += blueprint.files.length;
        continue;
      }
      pendingFiles += matched.unmatchedFiles;
      for (const itemId of matched.itemIds) {
        if (desiredSeen.has(itemId)) continue;
        desiredSeen.add(itemId);
        desiredItemIds.push(itemId);
      }
    }
    desiredCount = desiredItemIds.length;

    if (desiredCount === 0 && !spec.createWhenEmpty && tracked === null) {
      return emptyItem(spec, PLAYLIST_ACTION.skipped, {
        pendingAlbums,
        pendingFiles,
        message: "imported discovery albums are not in the media server yet",
      });
    }

    let remotePlaylist: MediaPlaylist | null =
      tracked?.remotePlaylistId === null || tracked?.remotePlaylistId === undefined
        ? null
        : byId.get(tracked.remotePlaylistId) ?? null;
    let currentEntries: readonly MediaPlaylistEntry[] | null = null;
    if (tracked === null && remotePlaylist === null) {
      const candidates = context.remote.filter(
        (playlist) =>
          playlist.name === spec.name &&
          !managedIds.has(playlist.id) &&
          isAdoptablePlaylist(playlist),
      );
      if (candidates.length === 1) remotePlaylist = candidates[0] ?? null;
    }
    if (remotePlaylist !== null) {
      currentEntries = await playlists.entries(remotePlaylist.id, owner.userId);
      if (currentEntries === null) remotePlaylist = null;
    }

    const nameChanged = tracked !== null && tracked.name !== spec.name;
    const ownerChanged =
      tracked !== null &&
      tracked.ownerUserId !== null &&
      tracked.ownerUserId !== owner.userId;
    const missingRemote = remotePlaylist === null;
    const mustCreate = missingRemote || nameChanged || ownerChanged;

    if (mustCreate) {
      const oldRemoteId = tracked?.remotePlaylistId ?? null;
      const action: MediaPlaylistAction =
        tracked === null ? PLAYLIST_ACTION.create : PLAYLIST_ACTION.update;
      const message = nameChanged
        ? "playlist name changed; recreating it"
        : ownerChanged
          ? "playlist owner changed; recreating it"
          : tracked !== null && missingRemote
            ? "tracked playlist is missing on the server; recreating it"
            : null;
      if (dryRun) {
        return emptyItem(spec, action, {
          remotePlaylistId: oldRemoteId,
          desiredCount,
          currentCount: 0,
          addCount: desiredCount,
          pendingAlbums,
          pendingFiles,
          message,
        });
      }
      const created = await playlists.create(owner.userId, {
        name: spec.name,
        mediaType: "audio",
        isPublic: true,
      });
      if (desiredItemIds.length > 0) {
        await playlists.addItems(created.id, owner.userId, desiredItemIds);
      }
      let deleteNote: string | null = null;
      if (oldRemoteId !== null) {
        try {
          await playlists.deletePlaylist(oldRemoteId, owner.userId);
        } catch (error) {
          deleteNote = `old playlist could not be deleted: ${messageOf(error)}`;
          context.logger?.warn("media playlist old copy could not be removed", {
            integrationId,
            playlistId: oldRemoteId,
            reason: messageOf(error),
          });
        }
      }
      upsertMediaPlaylist({
        integrationId,
        kind: spec.kind,
        period: spec.period,
        name: spec.name,
        remotePlaylistId: created.id,
        ownerUserId: owner.userId,
        itemCount: desiredCount,
        lastSyncedAt: nowIso,
        lastError: deleteNote,
        at: nowIso,
      });
      return emptyItem(spec, action, {
        remotePlaylistId: created.id,
        desiredCount,
        addCount: desiredCount,
        pendingAlbums,
        pendingFiles,
        message: deleteNote ?? message,
      });
    }

    // A remote playlist exists under the right name: diff and apply.
    const remoteId = remotePlaylist?.id ?? null;
    if (remoteId === null || currentEntries === null) {
      throw new Error("the remote playlist disappeared during sync");
    }
    const plan = planPlaylistDiff(desiredItemIds, currentEntries);
    if (plan.unchanged) {
      if (!dryRun) {
        upsertMediaPlaylist({
          integrationId,
          kind: spec.kind,
          period: spec.period,
          name: spec.name,
          remotePlaylistId: remoteId,
          ownerUserId: owner.userId,
          itemCount: desiredCount,
          lastSyncedAt: nowIso,
          lastError: null,
          at: nowIso,
        });
      }
      return emptyItem(spec, PLAYLIST_ACTION.unchanged, {
        remotePlaylistId: remoteId,
        desiredCount,
        currentCount: currentEntries.length,
        pendingAlbums,
        pendingFiles,
      });
    }
    if (!dryRun) {
      if (plan.removeEntryIds.length > 0) {
        await playlists.removeItems(remoteId, plan.removeEntryIds);
      }
      if (plan.addItemIds.length > 0) {
        await playlists.addItems(remoteId, owner.userId, plan.addItemIds);
      }
      upsertMediaPlaylist({
        integrationId,
        kind: spec.kind,
        period: spec.period,
        name: spec.name,
        remotePlaylistId: remoteId,
        ownerUserId: owner.userId,
        itemCount: desiredCount,
        lastSyncedAt: nowIso,
        lastError: null,
        at: nowIso,
      });
    }
    return emptyItem(spec, PLAYLIST_ACTION.update, {
      remotePlaylistId: remoteId,
      desiredCount,
      currentCount: currentEntries.length,
      addCount: plan.added,
      removeCount: plan.removed,
      pendingAlbums,
      pendingFiles,
      message: plan.rebuild ? "playlist order differed; rebuilding" : null,
    });
  } catch (error) {
    const message = messageOf(error);
    if (!dryRun && tracked !== null) {
      try {
        upsertMediaPlaylist({
          integrationId,
          kind: spec.kind,
          period: spec.period,
          name: tracked.name,
          remotePlaylistId: tracked.remotePlaylistId,
          ownerUserId: tracked.ownerUserId,
          itemCount: tracked.itemCount,
          lastSyncedAt: tracked.lastSyncedAt,
          lastError: message,
          at: nowIso,
        });
      } catch {
        // The report still carries the original failure.
      }
    }
    return emptyItem(spec, PLAYLIST_ACTION.error, {
      remotePlaylistId: tracked?.remotePlaylistId ?? null,
      desiredCount,
      pendingAlbums,
      pendingFiles,
      message,
    });
  }
}

/** Remove tracked discovery playlists older than the configured retention. */
export async function pruneRetiredPlaylists(
  context: PlaylistApplyContext,
  trackedRows: readonly MediaPlaylistRow[],
  settings: Settings,
  period: PlaylistPeriod,
): Promise<MediaPlaylistSyncItemView[]> {
  const { integrationId, playlists, owner, byId, dryRun, nowIso } = context;
  const retired: MediaPlaylistSyncItemView[] = [];
  if (!settings.playlists.discovery_enabled || settings.playlists.retention_months <= 0) {
    return retired;
  }
  const cutoff = shiftPeriodKey(period.key, -(settings.playlists.retention_months - 1));
  for (const row of trackedRows.filter(
    (entry) => entry.kind === "discovery_month" && entry.period < cutoff,
  )) {
    const base: PlaylistSpec = {
      kind: row.kind,
      period: row.period,
      name: row.name,
      blueprints: [],
      createWhenEmpty: false,
    };
    try {
      const note = `older than ${settings.playlists.retention_months} months`;
      if (dryRun) {
        retired.push(
          emptyItem(base, PLAYLIST_ACTION.delete, {
            remotePlaylistId: row.remotePlaylistId,
            currentCount: row.itemCount,
            removeCount: row.itemCount,
            message: note,
          }),
        );
        continue;
      }
      if (row.remotePlaylistId !== null && byId.has(row.remotePlaylistId)) {
        await playlists.deletePlaylist(row.remotePlaylistId, owner.userId);
      }
      deleteMediaPlaylistRow(row.id);
      retired.push(
        emptyItem(base, PLAYLIST_ACTION.delete, {
          remotePlaylistId: row.remotePlaylistId,
          currentCount: row.itemCount,
          removeCount: row.itemCount,
          message: note,
        }),
      );
    } catch (error) {
      const message = messageOf(error);
      if (!dryRun) {
        try {
          upsertMediaPlaylist({
            integrationId,
            kind: row.kind,
            period: row.period,
            name: row.name,
            remotePlaylistId: row.remotePlaylistId,
            ownerUserId: row.ownerUserId,
            itemCount: row.itemCount,
            lastSyncedAt: row.lastSyncedAt,
            lastError: message,
            at: nowIso,
          });
        } catch {
          // The report still carries the original failure.
        }
      }
      retired.push(emptyItem(base, PLAYLIST_ACTION.error, { message }));
    }
  }
  return retired;
}
