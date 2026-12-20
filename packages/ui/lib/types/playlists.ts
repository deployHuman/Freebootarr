/** Media-server playlists kept in step with Freebootarr's music imports. */
export interface MediaPlaylistRowView {
  id: number;
  integrationId: string;
  kind: "new_this_month" | "discovery_month";
  period: string;
  name: string;
  remotePlaylistId: string | null;
  ownerUserId: string | null;
  itemCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaPlaylistCapabilitiesView {
  playlists: boolean;
}

export interface IntegrationPlaylistsResponse {
  integrationId: string;
  integrationName: string;
  playlistUserId: string | null;
  enabled: boolean;
  capabilities: MediaPlaylistCapabilitiesView;
  playlists: MediaPlaylistRowView[];
}

export interface MediaPlaylistSyncItemView {
  kind: "new_this_month" | "discovery_month";
  period: string;
  name: string;
  action: "create" | "update" | "delete" | "unchanged" | "skipped" | "error";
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
  status: "synced" | "preview" | "skipped" | "error";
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
