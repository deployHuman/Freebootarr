/**
 * Server composition for media-server playlists.
 *
 * The sync engine in core is product-agnostic; this module gathers every
 * enabled media-server instance whose adapter advertises the playlist
 * capability, builds its port through the same `mediaServerFor` the routes use,
 * and hands the list to the engine. A later adapter (Plex, another server)
 * joins by setting `capabilities.playlists` and exposing `port.playlists`;
 * nothing here names a product.
 */

import {
  messageOf,
  effectiveSettings,
  mediaServerImplementation,
  syncMediaPlaylists,
  type JobContext,
  type JobHandler,
  type Logger,
  type MediaPlaylistIntegration,
  type Settings,
} from "@freebootarr/core";
import { backfillDiscoveryImports } from "./discovery-additions.js";
import { integrationStore, mediaServerFor } from "./integrations.js";

export interface SkippedPlaylistIntegration {
  readonly integrationId: string;
  readonly integrationName: string;
  readonly reason: string;
}

export interface MediaPlaylistTargetListing {
  readonly targets: readonly MediaPlaylistIntegration[];
  readonly skipped: readonly SkippedPlaylistIntegration[];
}

/**
 * Enabled media-server instances that can manage playlists, with their ports.
 * A product that does not support playlists (Plex today) is simply not listed;
 * an instance whose secret is missing is reported as skipped, not thrown.
 */
export function mediaPlaylistTargets(
  logger?: Pick<Logger, "warn">,
): MediaPlaylistTargetListing {
  const targets: MediaPlaylistIntegration[] = [];
  const skipped: SkippedPlaylistIntegration[] = [];
  for (const instance of integrationStore().list()) {
    if (instance.kind === "qbittorrent") continue;
    const implementation = mediaServerImplementation(instance.kind);
    if (implementation === null || !implementation.available) continue;
    if (!implementation.capabilities.playlists) continue;
    if (!instance.enabled) {
      skipped.push({
        integrationId: instance.id,
        integrationName: instance.name,
        reason: "the instance is disabled",
      });
      continue;
    }
    try {
      const { port } = mediaServerFor(instance);
      targets.push({
        id: instance.id,
        name: instance.name,
        implementation: instance.kind,
        playlistUserId: instance.playlistUserId ?? null,
        port,
      });
    } catch (error) {
      const reason = messageOf(error);
      skipped.push({
        integrationId: instance.id,
        integrationName: instance.name,
        reason,
      });
      logger?.warn("a media server was skipped for playlist sync", {
        integrationId: instance.id,
        reason,
      });
    }
  }
  return { targets, skipped };
}

export interface MediaPlaylistsHandlerOptions {
  readonly settings?: Settings;
  readonly now?: () => string;
  readonly logger?: Logger;
  /** Test seam: replaces the integration-store scan. */
  readonly targets?: () => MediaPlaylistTargetListing;
  /** Test seam: replaces the wanted-store backfill. */
  readonly backfill?: () => number;
}

export interface MediaPlaylistsJobSummary {
  readonly wired: boolean;
  readonly reason?: string;
  readonly runId: string | null;
  readonly integrations: number;
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
  readonly unchanged: number;
  readonly pendingAlbums: number;
  readonly pendingFiles: number;
  readonly errors: number;
}

const ZERO_SUMMARY: Omit<MediaPlaylistsJobSummary, "wired"> = {
  runId: null,
  integrations: 0,
  created: 0,
  updated: 0,
  deleted: 0,
  unchanged: 0,
  pendingAlbums: 0,
  pendingFiles: 0,
  errors: 0,
};

/**
 * The scheduled playlist pass: applies the same sync the route applies. Off
 * while `playlists.enabled` is off, and truthfully wired:false when no enabled
 * media server supports playlists.
 */
export function createMediaPlaylistsHandler(
  options: MediaPlaylistsHandlerOptions = {},
): JobHandler {
  return async (context: JobContext): Promise<MediaPlaylistsJobSummary> => {
    const settings = options.settings ?? effectiveSettings();
    const logger = options.logger ?? context.log;
    if (!settings.playlists.enabled) {
      return { wired: false, reason: "playlists.enabled is off", ...ZERO_SUMMARY };
    }
    const listing = options.targets?.() ?? mediaPlaylistTargets(logger);
    if (listing.targets.length === 0) {
      return {
        wired: false,
        reason: "no enabled media server supports playlist management",
        ...ZERO_SUMMARY,
      };
    }
    try {
      (options.backfill ?? backfillDiscoveryImports)();
    } catch (error) {
      logger.warn("legacy discovery imports could not be backfilled for playlists", {
        reason: messageOf(error),
      });
    }
    const report = await syncMediaPlaylists({
      integrations: listing.targets,
      settings,
      dryRun: false,
      actor: "job:media-playlists",
      ...(options.now === undefined ? {} : { now: options.now() }),
      signal: context.signal,
      logger,
      emit: (type, payload) => context.emit(type, payload),
    });
    return {
      wired: true,
      runId: report.runId,
      integrations: report.totals.integrations,
      created: report.totals.created,
      updated: report.totals.updated,
      deleted: report.totals.deleted,
      unchanged: report.totals.unchanged,
      pendingAlbums: report.totals.pendingAlbums,
      pendingFiles: report.totals.pendingFiles,
      errors: report.totals.errors,
    };
  };
}
