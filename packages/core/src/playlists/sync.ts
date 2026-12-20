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
 *
 * The per-playlist work lives in `sync-apply.ts` and the pure helpers in
 * `sync-helpers.ts`; this module owns the run, its report and its totals.
 */

import { randomUUID } from "node:crypto";
import { messageOf } from "../errors.js";
import { EVENT_TYPE } from "../events/types.js";
import type { MediaAlbumMatch } from "../integrations/media-server.js";
import { selectMediaPlaylists } from "../persist/media-playlists.js";
import { buildPlaylistSources } from "./desired.js";
import { playlistPeriodAt } from "./period.js";
import {
  applyPlaylistSpec,
  pruneRetiredPlaylists,
  type PlaylistApplyContext,
} from "./sync-apply.js";
import { buildSpecs, resolveOwner, totalsOf } from "./sync-helpers.js";
import type {
  MediaPlaylistIntegrationReportView,
  MediaPlaylistSyncItemView,
  MediaPlaylistsSyncReport,
  PlaylistSpec,
  SyncMediaPlaylistsOptions,
} from "./sync-types.js";
import { PLAYLIST_ACTION, PLAYLIST_STATUS } from "./vocabulary.js";

export {
  PLAYLIST_ACTION,
  PLAYLIST_ACTIONS,
  PLAYLIST_STATUS,
  PLAYLIST_STATUSES,
  type MediaPlaylistAction,
  type MediaPlaylistSyncStatus,
} from "./vocabulary.js";
export type {
  MediaPlaylistIntegration,
  MediaPlaylistIntegrationReportView,
  MediaPlaylistSyncItemView,
  MediaPlaylistsSyncReport,
  MediaPlaylistsSyncTotals,
  SyncMediaPlaylistsOptions,
} from "./sync-types.js";

function skippedReport(
  integration: SyncMediaPlaylistsOptions["integrations"][number],
  status: MediaPlaylistIntegrationReportView["status"],
  message: string,
): MediaPlaylistIntegrationReportView {
  return {
    integrationId: integration.id,
    integrationName: integration.name,
    implementation: integration.implementation,
    ownerUserId: null,
    ownerName: null,
    ownerSource: "none",
    status,
    message,
    playlists: [],
  };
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
      integrations: options.integrations.map((integration) =>
        skippedReport(
          integration,
          PLAYLIST_STATUS.skipped,
          "media playlists are disabled (playlists.enabled is off)",
        ),
      ),
      totals: totalsOf([]),
    };
  }

  let specs: PlaylistSpec[];
  try {
    specs = buildSpecs(settings, period, buildPlaylistSources(settings, period));
  } catch (error) {
    const message = messageOf(error);
    const skippedReports = options.integrations.map((integration) =>
      skippedReport(integration, PLAYLIST_STATUS.error, message),
    );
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
      const context: PlaylistApplyContext = {
        integrationId: integration.id,
        playlists,
        owner,
        remote,
        byId,
        managedIds,
        matchCache: new Map<string, MediaAlbumMatch | null>(),
        dryRun,
        nowIso,
        signal: options.signal,
        logger: options.logger,
      };

      const synced: MediaPlaylistSyncItemView[] = [];
      for (const spec of specs) {
        if (options.signal?.aborted === true) throw new Error("media playlist sync aborted");
        synced.push(await applyPlaylistSpec(context, spec));
      }
      synced.push(...(await pruneRetiredPlaylists(context, trackedRows, settings, period)));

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
