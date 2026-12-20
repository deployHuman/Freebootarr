/**
 * The closed vocabulary for playlist sync actions and integration statuses.
 */

export const PLAYLIST_ACTIONS = [
  "create",
  "update",
  "delete",
  "unchanged",
  "skipped",
  "error",
] as const;
export type MediaPlaylistAction = (typeof PLAYLIST_ACTIONS)[number];

export const PLAYLIST_ACTION = {
  create: "create",
  update: "update",
  delete: "delete",
  unchanged: "unchanged",
  skipped: "skipped",
  error: "error",
} as const satisfies Readonly<Record<MediaPlaylistAction, MediaPlaylistAction>>;

export const PLAYLIST_STATUSES = ["synced", "preview", "skipped", "error"] as const;
export type MediaPlaylistSyncStatus = (typeof PLAYLIST_STATUSES)[number];

export const PLAYLIST_STATUS = {
  synced: "synced",
  preview: "preview",
  skipped: "skipped",
  error: "error",
} as const satisfies Readonly<Record<MediaPlaylistSyncStatus, MediaPlaylistSyncStatus>>;
