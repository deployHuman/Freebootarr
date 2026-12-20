/**
 * The generic media-playlist sync engine.
 *
 * It knows nothing about Jellyfin or Plex. A server contributes a
 * `MediaPlaylistPort` plus its playlist-owner preference; this module decides
 * what the playlist should contain from Freebootarr's own ledger, resolves the
 * albums on that server, diffs the server's current entries and applies the
 * minimum change. Every write is gated by `playlists.enabled` (on by default)
 * and every preview is a true dry run: no remote mutation and no database
 * write.
 */

import { randomUUID } from "node:crypto";
import { normalisePortablePath } from "../text/index.js";
import { messageOf } from "../errors.js";
import { EVENT_TYPE } from "../events/types.js";
import { IntegrationError } from "../integrations/errors.js";
import type {
  MediaAlbumMatch,
  MediaPlaylist,
  MediaPlaylistEntry,
  MediaServerPort,
  MediaServerUser,
} from "../integrations/media-server.js";
import type { Logger } from "../logs/logger.js";
import {
  deleteMediaPlaylistRow,
  selectMediaPlaylist,
  selectMediaPlaylists,
  upsertMediaPlaylist,
  type MediaPlaylistKind,
} from "../persist/media-playlists.js";
import type { Settings } from "../settings.js";
import { planPlaylistDiff } from "./diff.js";
import { buildPlaylistSources, type PlaylistAlbumBlueprint } from "./desired.js";
import { playlistPeriodAt, renderPlaylistName, shiftPeriodKey, validatePlaylistName } from "./period.js";
import {
  PLAYLIST_ACTION,
  PLAYLIST_STATUS,
  type MediaPlaylistAction,
  type MediaPlaylistSyncStatus,
} from "./vocabulary.js";

export {
  PLAYLIST_ACTION,
  PLAYLIST_ACTIONS,
  PLAYLIST_STATUS,
  PLAYLIST_STATUSES,
  type MediaPlaylistAction,
  type MediaPlaylistSyncStatus,
} from "./vocabulary.js";

export interface MediaPlaylistIntegration {
  readonly id: string;
  readonly name: string;
  readonly implementation: string;
  /** Configured playlist owner (id or name); null means "pick the server admin". */
  readonly playlistUserId: string | null;
  readonly port: MediaServerPort;
}

export interface MediaPlaylistSyncItemView {
  kind: MediaPlaylistKind;
  period: string;
  name: string;
  action: MediaPlaylistAction;
  remotePlaylistId: string | null;
  desiredCount: number;
  currentCount: number;
  addCount: number;
  removeCount: number;
  pendingAlbums: number;
  pendingFiles: number;
  message: string | null;
}

export interface MediaPlaylistIntegrationReportView {
  integrationId: string;
  integrationName: string;
  implementation: string;
  ownerUserId: string | null;
  ownerName: string | null;
  ownerSource: "setting" | "administrator" | "single-user" | "none";
  status: MediaPlaylistSyncStatus;
  message: string | null;
  playlists: MediaPlaylistSyncItemView[];
}

export interface MediaPlaylistsSyncTotals {
  integrations: number;
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  pendingAlbums: number;
  pendingFiles: number;
  errors: number;
}

export interface MediaPlaylistsSyncReport {
  dryRun: boolean;
  enabled: boolean;
  runId: string;
  startedAt: string;
  finishedAt: string;
  integrations: MediaPlaylistIntegrationReportView[];
  totals: MediaPlaylistsSyncTotals;
}

export interface SyncMediaPlaylistsOptions {
  readonly integrations: readonly MediaPlaylistIntegration[];
  readonly settings: Settings;
  /** Injectable clock, as an ISO instant. */
  readonly now?: string;
  readonly dryRun: boolean;
  readonly actor: string;
  readonly runId?: string;
  /** Aborts between albums and between playlists; a written playlist is already recorded. */
  readonly signal?: AbortSignal;
  readonly logger?: Pick<Logger, "info" | "warn" | "error">;
  readonly emit?: (type: string, payload: Record<string, unknown>) => void;
}

interface PlaylistSpec {
  readonly kind: MediaPlaylistKind;
  readonly period: string;
  readonly name: string;
  readonly blueprints: readonly PlaylistAlbumBlueprint[];
  readonly createWhenEmpty: boolean;
}

interface ResolvedOwner {
  readonly userId: string;
  readonly name: string | null;
  readonly source: "setting" | "administrator" | "single-user";
}

function sameAccountId(left: string, right: string): boolean {
  return left.replaceAll("-", "").toLowerCase() === right.replaceAll("-", "").toLowerCase();
}

async function resolveOwner(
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

function matchAlbumTracks(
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
function isAdoptablePlaylist(playlist: MediaPlaylist): boolean {
  const path = playlist.path?.toLowerCase() ?? "";
  if (path.endsWith(".m3u") || path.endsWith(".m3u8") || path.endsWith(".pls")) return false;
  if (playlist.mediaType === null) return true;
  const mediaType = playlist.mediaType.toLowerCase();
  return mediaType === "audio" || mediaType === "mixed";
}

function buildSpecs(
  settings: Settings,
  period: ReturnType<typeof playlistPeriodAt>,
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

function emptyItem(
  spec: PlaylistSpec,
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

function totalsOf(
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

export async function syncMediaPlaylists(
  options: SyncMediaPlaylistsOptions,
): Promise<MediaPlaylistsSyncReport> {
  const { settings, dryRun } = options;
  const nowIso = options.now ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new RangeError(`now is not an ISO instant: ${nowIso}`);
  const runId = options.runId ?? randomUUID();
  const period = playlistPeriodAt(nowMs, settings.general.timezone);
  const reports: MediaPlaylistIntegrationReportView[] = [];

  if (!settings.playlists.enabled && !dryRun) {
    return {
      dryRun,
      enabled: false,
      runId,
      startedAt: nowIso,
      finishedAt: nowIso,
      integrations: options.integrations.map((integration) => ({
        integrationId: integration.id,
        integrationName: integration.name,
        implementation: integration.implementation,
        ownerUserId: null,
        ownerName: null,
        ownerSource: "none",
        status: PLAYLIST_STATUS.skipped,
        message: "media playlists are disabled (playlists.enabled is off)",
        playlists: [],
      })),
      totals: totalsOf([]),
    };
  }

  let specs: PlaylistSpec[];
  try {
    specs = buildSpecs(settings, period, buildPlaylistSources(settings, period));
  } catch (error) {
    const message = messageOf(error);
    const skippedReports = options.integrations.map((integration) => ({
      integrationId: integration.id,
      integrationName: integration.name,
      implementation: integration.implementation,
      ownerUserId: null,
      ownerName: null,
      ownerSource: "none" as const,
      status: PLAYLIST_STATUS.error,
      message,
      playlists: [],
    }));
    if (!dryRun) {
      options.logger?.error("media playlist sync could not start", { reason: message });
    }
    return {
      dryRun,
      enabled: settings.playlists.enabled,
      runId,
      startedAt: nowIso,
      finishedAt: nowIso,
      integrations: skippedReports,
      totals: totalsOf(skippedReports),
    };
  }

  for (const integration of options.integrations) {
    const report: MediaPlaylistIntegrationReportView = {
      integrationId: integration.id,
      integrationName: integration.name,
      implementation: integration.implementation,
      ownerUserId: null,
      ownerName: null,
      ownerSource: "none",
      status: dryRun ? PLAYLIST_STATUS.preview : PLAYLIST_STATUS.synced,
      message: null,
      playlists: [],
    };
    reports.push(report);
    const playlists = integration.port.playlists;
    if (playlists === undefined) {
      report.status = PLAYLIST_STATUS.skipped;
      report.message = `${integration.implementation} does not support playlist management`;
      continue;
    }

    try {
      const users = integration.port.users === undefined ? null : await integration.port.users();
      const owner = await resolveOwner(integration, users);
      report.ownerUserId = owner.userId;
      report.ownerName = owner.name;
      report.ownerSource = owner.source;

      const remote = await playlists.list(owner.userId);
      const byId = new Map(remote.map((playlist) => [playlist.id, playlist]));
      const trackedRows = selectMediaPlaylists(integration.id);
      const managedIds = new Set(
        trackedRows
          .map((row) => row.remotePlaylistId)
          .filter((value): value is string => value !== null),
      );
      const matchCache = new Map<string, MediaAlbumMatch | null>();

      const syncSpec = async (spec: PlaylistSpec): Promise<MediaPlaylistSyncItemView> => {
        const tracked = selectMediaPlaylist(integration.id, spec.kind, spec.period);
        let pendingAlbums = 0;
        let pendingFiles = 0;
        let desiredCount = 0;

        try {
          if (spec.blueprints.length === 0 && !spec.createWhenEmpty && tracked === null) {
            return emptyItem(spec, PLAYLIST_ACTION.skipped, { message: "no discovery imports for this month yet" });
          }

          const desiredItemIds: string[] = [];
          const desiredSeen = new Set<string>();
          for (const blueprint of spec.blueprints) {
            if (options.signal?.aborted === true) throw new Error("media playlist sync aborted");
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
            const candidates = remote.filter(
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
                options.logger?.warn("media playlist old copy could not be removed", {
                  integrationId: integration.id,
                  playlistId: oldRemoteId,
                  reason: messageOf(error),
                });
              }
            }
            upsertMediaPlaylist({
              integrationId: integration.id,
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
                integrationId: integration.id,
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
              integrationId: integration.id,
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
                integrationId: integration.id,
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
      };

      const synced: MediaPlaylistSyncItemView[] = [];
      for (const spec of specs) {
        if (options.signal?.aborted === true) throw new Error("media playlist sync aborted");
        synced.push(await syncSpec(spec));
      }

      if (
        settings.playlists.discovery_enabled &&
        settings.playlists.retention_months > 0
      ) {
        const cutoff = shiftPeriodKey(
          period.key,
          -(settings.playlists.retention_months - 1),
        );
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
              synced.push(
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
            synced.push(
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
                  integrationId: integration.id,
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
            synced.push(emptyItem(base, PLAYLIST_ACTION.error, { message }));
          }
        }
      }

      report.playlists = synced;
      if (synced.some((item) => item.action === PLAYLIST_ACTION.error)) {
        report.status = PLAYLIST_STATUS.error;
      } else report.status = dryRun ? PLAYLIST_STATUS.preview : PLAYLIST_STATUS.synced;
      if (report.status === PLAYLIST_STATUS.error) {
        report.message =
          synced.find((item) => item.action === PLAYLIST_ACTION.error)?.message ?? null;
      }
    } catch (error) {
      report.status = PLAYLIST_STATUS.error;
      report.message = messageOf(error);
      if (!dryRun) {
        options.logger?.warn("media playlist sync failed for an integration", {
          integrationId: integration.id,
          reason: report.message,
        });
      }
    }

    if (!dryRun) {
      const counts = {
        created: report.playlists.filter((item) => item.action === PLAYLIST_ACTION.create).length,
        updated: report.playlists.filter((item) => item.action === PLAYLIST_ACTION.update).length,
        deleted: report.playlists.filter((item) => item.action === PLAYLIST_ACTION.delete).length,
        unchanged:
          report.playlists.filter((item) => item.action === PLAYLIST_ACTION.unchanged).length,
        errors: report.playlists.filter((item) => item.action === PLAYLIST_ACTION.error).length,
      };
      options.emit?.(EVENT_TYPE.mediaPlaylistsSynced, {
        integrationId: integration.id,
        integrationName: integration.name,
        ownerUserId: report.ownerUserId,
        ownerSource: report.ownerSource,
        status: report.status,
        message: report.message,
        ...counts,
      });
      options.logger?.info("media playlist sync finished", {
        integrationId: integration.id,
        status: report.status,
        ...counts,
        message: report.message,
      });
    }
  }

  return {
    dryRun,
    enabled: settings.playlists.enabled,
    runId,
    startedAt: nowIso,
    finishedAt: nowIso,
    integrations: reports,
    totals: totalsOf(reports),
  };
}
