/**
 * The persisted event types the core writes to the append-only stream.
 *
 * This map is the one home for event type strings in core; every domain
 * constant and `appendEvent` call derives its value from it instead of
 * repeating a literal. `packages/ui/lib/events/constants.ts` holds the
 * intentional mirror the dashboard uses to classify and explain the same
 * rows; the two maps must keep the same keys and values.
 *
 * `OUTBOUND_EVENT_TYPE` is separate because a synthetic webhook test envelope
 * is sent to a receiver but never appended to the persisted event stream.
 */

export const EVENT_TYPE = {
  decisionRecorded: "decision.recorded",
  discoverWantApplied: "discover.want.applied",
  discoverDismissed: "discover.dismissed",
  discoverMusicRecommended: "discover.music.recommended",
  wantedAdded: "wanted.added",
  wantedStateChanged: "wanted.state.changed",
  wantedQualityChanged: "wanted.quality.changed",
  wantedRemoved: "wanted.removed",
  wantedBulkApplied: "wanted.bulk.applied",
  wantedCapHeld: "wanted.cap.held",
  wantedAcquireGrabbed: "wanted.acquire.grabbed",
  wantedAcquireFailed: "wanted.acquire.failed",
  jobFailed: "job.failed",
  jobFinished: "job.finished",
  jobStarted: "job.started",
  musicEnrichSettled: "music.enrich.settled",
  libraryAdopted: "library.adopted",
  libraryScanFinished: "library.scan.finished",
  libraryAutoImportFinished: "library.auto-import.finished",
  libraryMetadataRefreshed: "library.metadata.refreshed",
  libraryPolicyChanged: "library.policy.changed",
  libraryBackfillCompleted: "library.backfill.completed",
  libraryHeld: "library.held",
  libraryOrganised: "library.organised",
  libraryUndone: "library.undone",
  libraryMetadataResearched: "library.metadata.researched",
  libraryMetadataDecided: "library.metadata.decided",
  libraryMetadataWritten: "library.metadata.written",
  libraryMetadataUndone: "library.metadata.undone",
  libraryTagsRepaired: "library.tags.repaired",
  libraryMusicEnriched: "library.music.enriched",
  libraryMusicEnrichFailed: "library.music.enrich_failed",
  libraryMusicEnrichQueued: "library.music.enrich_queued",
  mediaPlaylistsSynced: "media.playlists.synced",
  importPlaced: "import.placed",
  importRefused: "import.refused",
  importCleanupSkipped: "import.cleanup_skipped",
  importCleanupWaiting: "import.cleanup_waiting",
  importFilesDeleted: "import.files_deleted",
  importCleanupRefused: "import.cleanup_refused",
  importNamingFallback: "import.naming_fallback",
  importHeldSweep: "import.held_sweep",
  importOutsideMatch: "import.outside_match",
  subtitleWritten: "subtitle.written",
  subtitleRefused: "subtitle.refused",
  grabSent: "grab.sent",
  grabFailed: "grab.failed",
  acquisitionGrabRefused: "acquisition.grab_refused",
  acquisitionGrabUnapproved: "acquisition.grab_unapproved",
  settingsChanged: "settings.changed",
  providerCreated: "provider.created",
  providerUpdated: "provider.updated",
  providerEnabled: "provider.enabled",
  providerDisabled: "provider.disabled",
  providerArchived: "provider.archived",
  providerFoldersProvisioned: "provider.folders_provisioned",
  authTokenCreated: "auth.token.created",
  authTokenRevoked: "auth.token.revoked",
  authOriginRefused: "auth.origin_refused",
  compatCommand: "compat.command",
  compatCommandRefused: "compat.command.refused",
  compatCommandTargetRefused: "compat.command.target_refused",
  compatTitleCreated: "compat.title.created",
  compatTitleUpdated: "compat.title.updated",
  tasteArtistAdded: "taste.artist_added",
  tasteArtistRemoved: "taste.artist_removed",
  tasteArtistUpdated: "taste.artist_updated",
  tasteCandidateAccepted: "taste.candidate_accepted",
  tasteCandidateRejected: "taste.candidate_rejected",
  notificationsDeliveryFailed: "notifications.delivery_failed",
  setupArrImport: "setup.arr_import",
  recoveryPruned: "recovery.pruned",
  recoveryRestored: "recovery.restored",
  eventPruned: "events.pruned",
  pluginInstalled: "plugin.installed",
  pluginActivated: "plugin.activated",
  pluginDeactivated: "plugin.deactivated",
  pluginRemoved: "plugin.removed",
  pluginReady: "plugin.ready",
  pluginCrashed: "plugin.crashed",
  pluginDisabled: "plugin.disabled",
  pluginStopped: "plugin.stopped",
  pluginStartRefused: "plugin.start_refused",
} as const;

export type PersistedEventType = (typeof EVENT_TYPE)[keyof typeof EVENT_TYPE];

/** Synthetic envelopes a receiver sees that never enter the persisted stream. */
export const OUTBOUND_EVENT_TYPE = {
  notificationsTest: "notifications.test",
} as const;

export type OutboundEventType =
  (typeof OUTBOUND_EVENT_TYPE)[keyof typeof OUTBOUND_EVENT_TYPE];
