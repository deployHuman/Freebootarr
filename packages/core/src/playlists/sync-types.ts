/**
 * The shapes the media-playlist sync reports back, and the options it takes.
 *
 * Kept apart from the sync itself so a route or a UI type can name the report
 * without pulling the engine, and so the sync module stays small.
 */

import type { MediaServerPort } from "../integrations/media-server.js";
import type { Logger } from "../logs/logger.js";
import type { MediaPlaylistKind } from "../persist/media-playlists.js";
import type { Settings } from "../settings.js";
import type { PlaylistAlbumBlueprint } from "./desired.js";
import type { MediaPlaylistAction, MediaPlaylistSyncStatus } from "./vocabulary.js";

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

/** One playlist the sync should manage, resolved from settings and the ledger. */
export interface PlaylistSpec {
  readonly kind: MediaPlaylistKind;
  readonly period: string;
  readonly name: string;
  readonly blueprints: readonly PlaylistAlbumBlueprint[];
  readonly createWhenEmpty: boolean;
}

/** The account chosen to own an integration's playlists. */
export interface ResolvedOwner {
  readonly userId: string;
  readonly name: string | null;
  readonly source: "setting" | "administrator" | "single-user";
}
