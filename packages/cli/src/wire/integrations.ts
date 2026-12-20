/** Media-server integration instances and qBittorrent's read routes. */

/** Integration instances. Mirrors `packages/server/src/integrations.ts`. */
export interface IntegrationInstanceView {
  id: string;
  /** Set when the instance is a stored provider row rather than an env entry. */
  providerId?: string;
  kind: string;
  name: string;
  baseUrl: string;
  username?: string;
  category?: string;
  playlistUserId?: string;
  enabled: boolean;
  createdAt: string;
  createdBy: string;
  hasApiKey: boolean;
  source: string;
  secretLabel: string;
  available: boolean;
  unavailableReason: string | null;
}

export interface IntegrationsResponse {
  instances: IntegrationInstanceView[];
  envFallback: boolean;
}

export interface MediaServerCapabilitiesView {
  search: boolean;
  item: boolean;
  recentlyAdded: boolean;
  refresh: boolean;
  libraries: boolean;
  users: boolean;
  favourites: boolean;
  playlists: boolean;
}

/** The descriptor `/api/integrations/implementations` publishes. */
export interface MediaServerImplementationView {
  id: string;
  label: string;
  available: boolean;
  unavailableReason: string | null;
  secretLabel: string;
  settings: readonly {
    field: string;
    label?: string;
    kind: string;
    required: boolean;
    help: string;
  }[];
  secrets: readonly {
    field: string;
    label?: string;
    required: boolean;
    help: string;
  }[];
  defaults: Readonly<Record<string, string>>;
  capabilities: MediaServerCapabilitiesView;
}

export interface MediaServerImplementationsResponse {
  implementations: MediaServerImplementationView[];
}

export interface IntegrationResponse {
  instance: IntegrationInstanceView;
}

export interface IntegrationTestResponse {
  ok: boolean;
  kind: string;
  version?: string;
  apiVersion?: string;
  categoryCount?: number;
  error?: { kind: string; message: string; retryAfterMs?: number };
}

export interface IntegrationRemoval {
  removed: boolean;
  id: string;
}

export interface MediaItemView {
  id: string;
  name: string;
  type: string;
  productionYear?: number;
  path?: string;
  providerIds: Record<string, string>;
  dateCreated?: string;
}

export interface IntegrationSearchResponse {
  items: MediaItemView[];
}

/** A media-server account whose favourites a sync may read. */
export interface MediaServerUser {
  id: string;
  name: string;
  isAdministrator?: boolean;
}

export interface IntegrationUsersResponse {
  users: MediaServerUser[];
}

/** qBittorrent read routes. Mirrors `packages/server/src/qbit.ts`. */
export interface QbitProbeResponse {
  ok: boolean;
  kind: string;
  version: string;
  apiVersion: string;
  categories: string[];
  defaultSavePath: string | null;
  queueingEnabled: boolean | null;
}

export interface QbitCategoriesResponse {
  categories: string[];
  details?: { name: string; path: string | null }[];
}

export interface QbitCategoryResponse {
  ok: boolean;
  name: string;
  created: boolean;
  path?: string | null;
}

export interface QbitQueueItemView {
  id: string;
  name: string;
  state: string;
  progress: number;
  sizeBytes: number | null;
  seeds: number | null;
  peers: number | null;
  category?: string | null;
  tags?: string[];
}

export interface QbitQueueResponse {
  total: number;
  byState: Record<string, number>;
  items: QbitQueueItemView[];
  /** Rows matching the q/state/category filters; absent when none were given. */
  matched?: number;
  filters?: { q: string | null; state: string | null; category: string | null };
}

export interface QbitTorrentCategoryResponse {
  ok: boolean;
  hash: string;
  name: string;
  previousCategory: string | null;
  category: string;
}

/** Whether a media server also queries MusicBrainz, which shares our rate limit. */
export type MusicBrainzTenantVerdict = "uses" | "does-not-use" | "unknown";

export interface MusicBrainzTenant {
  verdict: MusicBrainzTenantVerdict;
  /** Plugin names that look like a MusicBrainz provider, when the server lists them. */
  plugins: string[];
  /** Libraries whose metadata fetchers name MusicBrainz. */
  libraries: string[];
  /** Why the verdict is `unknown`, in words a person can act on. */
  reason?: string;
}

export interface MusicBrainzTenantResponse {
  tenant: MusicBrainzTenant;
}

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
