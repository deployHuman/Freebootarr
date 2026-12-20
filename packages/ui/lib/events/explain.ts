import { eventClassOfType } from "./classes";
import { EVENT_TYPE } from "./constants";
import { explainAccess } from "./explainers/access";
import { explainCompat } from "./explainers/compat";
import { explainDecision } from "./explainers/decision";
import { explainDiscover } from "./explainers/discover";
import { explainDownloads } from "./explainers/downloads";
import { explainFallback } from "./explainers/fallback";
import { explainImports } from "./explainers/imports";
import { explainJob } from "./explainers/jobs";
import { explainLibrary } from "./explainers/library";
import { explainMusicEnrich } from "./explainers/music-enrich";
import { explainNotifications } from "./explainers/notifications";
import { explainPlugins } from "./explainers/plugins";
import { explainProvider } from "./explainers/providers";
import { explainSettings } from "./explainers/settings";
import { explainSubtitles } from "./explainers/subtitles";
import { explainSystem } from "./explainers/system";
import { explainTaste } from "./explainers/taste";
import { explainWanted } from "./explainers/wanted";
import { explainWantedAcquire } from "./explainers/wanted-acquire";
import { asRecord } from "./format";
import type { EventRecord } from "../types";
import type { EventExplainer, EventExplanation } from "./types";

/**
 * Product event types mapped to the explainer that owns them. An unlisted type
 * still gets the class fallback card instead of raw JSON.
 */
function explainerRegistry(): ReadonlyMap<string, EventExplainer> {
  return new Map<string, EventExplainer>([
    [EVENT_TYPE.decisionRecorded, explainDecision],
    [EVENT_TYPE.discoverWantApplied, explainDiscover],
    [EVENT_TYPE.discoverDismissed, explainDiscover],
    [EVENT_TYPE.discoverMusicRecommended, explainDiscover],
    [EVENT_TYPE.wantedAdded, explainWanted],
    [EVENT_TYPE.wantedStateChanged, explainWanted],
    [EVENT_TYPE.wantedQualityChanged, explainWanted],
    [EVENT_TYPE.wantedRemoved, explainWanted],
    [EVENT_TYPE.wantedBulkApplied, explainWanted],
    [EVENT_TYPE.wantedCapHeld, explainWanted],
    [EVENT_TYPE.wantedAcquireGrabbed, explainWantedAcquire],
    [EVENT_TYPE.wantedAcquireFailed, explainWantedAcquire],
    [EVENT_TYPE.settingsChanged, explainSettings],
    [EVENT_TYPE.jobFailed, explainJob],
    [EVENT_TYPE.jobFinished, explainJob],
    [EVENT_TYPE.jobStarted, explainJob],
    [EVENT_TYPE.musicEnrichSettled, explainMusicEnrich],
    [EVENT_TYPE.libraryAdopted, explainLibrary],
    [EVENT_TYPE.libraryScanFinished, explainLibrary],
    [EVENT_TYPE.libraryAutoImportFinished, explainLibrary],
    [EVENT_TYPE.libraryMetadataRefreshed, explainLibrary],
    [EVENT_TYPE.libraryPolicyChanged, explainLibrary],
    [EVENT_TYPE.libraryBackfillCompleted, explainLibrary],
    [EVENT_TYPE.libraryHeld, explainLibrary],
    [EVENT_TYPE.libraryOrganised, explainLibrary],
    [EVENT_TYPE.libraryUndone, explainLibrary],
    [EVENT_TYPE.libraryMetadataResearched, explainLibrary],
    [EVENT_TYPE.libraryMetadataDecided, explainLibrary],
    [EVENT_TYPE.libraryMetadataWritten, explainLibrary],
    [EVENT_TYPE.libraryMetadataUndone, explainLibrary],
    [EVENT_TYPE.libraryTagsRepaired, explainLibrary],
    [EVENT_TYPE.libraryMusicEnriched, explainLibrary],
    [EVENT_TYPE.libraryMusicEnrichFailed, explainLibrary],
    [EVENT_TYPE.libraryMusicEnrichQueued, explainLibrary],
    [EVENT_TYPE.importPlaced, explainImports],
    [EVENT_TYPE.importRefused, explainImports],
    [EVENT_TYPE.importCleanupSkipped, explainImports],
    [EVENT_TYPE.importCleanupWaiting, explainImports],
    [EVENT_TYPE.importFilesDeleted, explainImports],
    [EVENT_TYPE.importCleanupRefused, explainImports],
    [EVENT_TYPE.importNamingFallback, explainImports],
    [EVENT_TYPE.importHeldSweep, explainImports],
    [EVENT_TYPE.importOutsideMatch, explainImports],
    [EVENT_TYPE.subtitleWritten, explainSubtitles],
    [EVENT_TYPE.subtitleRefused, explainSubtitles],
    [EVENT_TYPE.grabSent, explainDownloads],
    [EVENT_TYPE.grabFailed, explainDownloads],
    [EVENT_TYPE.acquisitionGrabRefused, explainDownloads],
    [EVENT_TYPE.acquisitionGrabUnapproved, explainDownloads],
    [EVENT_TYPE.providerCreated, explainProvider],
    [EVENT_TYPE.providerUpdated, explainProvider],
    [EVENT_TYPE.providerEnabled, explainProvider],
    [EVENT_TYPE.providerDisabled, explainProvider],
    [EVENT_TYPE.providerArchived, explainProvider],
    [EVENT_TYPE.providerFoldersProvisioned, explainProvider],
    [EVENT_TYPE.authTokenCreated, explainAccess],
    [EVENT_TYPE.authTokenRevoked, explainAccess],
    [EVENT_TYPE.authOriginRefused, explainAccess],
    [EVENT_TYPE.compatCommand, explainCompat],
    [EVENT_TYPE.compatCommandRefused, explainCompat],
    [EVENT_TYPE.compatCommandTargetRefused, explainCompat],
    [EVENT_TYPE.compatTitleCreated, explainCompat],
    [EVENT_TYPE.compatTitleUpdated, explainCompat],
    [EVENT_TYPE.tasteArtistAdded, explainTaste],
    [EVENT_TYPE.tasteArtistRemoved, explainTaste],
    [EVENT_TYPE.tasteArtistUpdated, explainTaste],
    [EVENT_TYPE.tasteCandidateAccepted, explainTaste],
    [EVENT_TYPE.tasteCandidateRejected, explainTaste],
    [EVENT_TYPE.notificationsDeliveryFailed, explainNotifications],
    [EVENT_TYPE.setupArrImport, explainSystem],
    [EVENT_TYPE.recoveryPruned, explainSystem],
    [EVENT_TYPE.recoveryRestored, explainSystem],
    [EVENT_TYPE.eventPruned, explainSystem],
    [EVENT_TYPE.pluginInstalled, explainPlugins],
    [EVENT_TYPE.pluginActivated, explainPlugins],
    [EVENT_TYPE.pluginDeactivated, explainPlugins],
    [EVENT_TYPE.pluginRemoved, explainPlugins],
    [EVENT_TYPE.pluginReady, explainPlugins],
    [EVENT_TYPE.pluginCrashed, explainPlugins],
    [EVENT_TYPE.pluginDisabled, explainPlugins],
    [EVENT_TYPE.pluginStopped, explainPlugins],
    [EVENT_TYPE.pluginStartRefused, explainPlugins],
  ]);
}

const EXPLAINERS = explainerRegistry();

export function explainEvent(event: EventRecord): EventExplanation {
  const eventClass = eventClassOfType(event.type);
  const payload = asRecord(event.payload) ?? {};
  const explainer = EXPLAINERS.get(event.type);
  return explainer === undefined
    ? explainFallback(event, payload, eventClass)
    : explainer(event, payload, eventClass);
}
