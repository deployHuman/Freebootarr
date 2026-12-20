/**
 * The single command table.
 *
 * If a command is not here it cannot be dispatched, cannot appear in
 * `commands --json`, and cannot be discovered by help. That is deliberate: an
 * agent's view of the surface and the dispatcher's view are the same list.
 */

import type { CommandDefinition } from "./command.js";
import {
  decisionsEvaluateCommand,
  decisionsListCommand,
  decisionsRecordCommand,
  decisionsShowCommand,
} from "./commands/decisions.js";
import { decideComparatorCommand } from "./commands/decide.js";
import {
  eventsListCommand,
  eventsPruneCommand,
  eventsStreamCommand,
} from "./commands/events.js";
import {
  importApplyCommand,
  importHeldCommand,
  importPlanCommand,
  importSweepCommand,
} from "./commands/import.js";
import {
  backupExportCommand,
  backupImportCommand,
  backupPreviewCommand,
} from "./commands/backup.js";
import {
  recoveryListCommand,
  recoveryPruneCommand,
  recoveryRestoreCommand,
} from "./commands/recovery.js";
import { sitesListCommand } from "./commands/sites.js";
import {
  definitionsAddCommand,
  definitionsListCommand,
  definitionsRemoveCommand,
  definitionsShowCommand,
  definitionsTestCommand,
} from "./commands/definitions.js";
import {
  setupClientPathsCommand,
  setupDetectCommand,
  setupDiscoverableCommand,
  setupLibrariesCommand,
  setupFoldersCommand,
  setupNetworkCommand,
  setupImportCommand,
  setupImportPreviewCommand,
  setupRootsCommand,
  setupScanCommand,
  setupStatusCommand,
  setupStorageCommand,
  setupVerifyCommand,
} from "./commands/setup.js";
import {
  storageAddCommand,
  storageBrowseCommand,
  storageCheckCommand,
  storageForgetCommand,
  storageListCommand,
  storageMountPlanCommand,
  storageMountsCommand,
  storageRefreshCommand,
  storageShowCommand,
} from "./commands/storage.js";
import { mediaListCommand } from "./commands/media.js";
import {
  notificationsStatusCommand,
  notificationsTestCommand,
} from "./commands/notifications.js";
import {
  integrationsAddCommand,
  integrationsImplementationsCommand,
  integrationsListCommand,
  integrationsMusicBrainzCommand,
  integrationsPlaylistsCommand,
  integrationsPlaylistsSyncCommand,
  integrationsRefreshCommand,
  integrationsRemoveCommand,
  integrationsSearchCommand,
  integrationsTestCommand,
  integrationsUpdateCommand,
  integrationsUsersCommand,
} from "./commands/integrations.js";
import {
  metadataAliasesCommand,
  metadataEntityCommand,
  metadataProvidersCommand,
  metadataSearchCommand,
} from "./commands/metadata.js";
import { parseCommand } from "./commands/parse.js";
import {
  subtitlesFetchCommand,
  subtitlesLookupCommand,
  subtitlesProvidersCommand,
  subtitlesRunsCommand,
  subtitlesUndoCommand,
} from "./commands/subtitles.js";
import {
  artworkCacheCommand,
  artworkFetchCommand,
  artworkPruneCommand,
} from "./commands/artwork.js";
import { logsListCommand, logsStatsCommand } from "./commands/logs.js";
import {
  jobsConfigureCommand,
  jobsListCommand,
  jobsRunCommand,
  jobsRunsCommand,
  jobsStartCommand,
  jobsStopCommand,
} from "./commands/jobs.js";
import { authStatusCommand } from "./commands/auth.js";
import { commandsCommand, helpCommand } from "./commands/meta.js";
import {
  pluginsActivateCommand,
  pluginsAnalysisCommand,
  pluginsDeactivateCommand,
  pluginsInstallCommand,
  pluginsListCommand,
  pluginsRemoveCommand,
  pluginsRunCommand,
  pluginsStatusCommand,
  pluginsStopCommand,
  pluginsValidateCommand,
} from "./commands/plugins.js";
import {
  libraryAdoptCommand,
  libraryBackfillCommand,
  libraryCatalogCommand,
  libraryEnrichCommand,
  libraryEpisodesCommand,
  libraryImportCommand,
  libraryListCommand,
  libraryMetadataCommand,
  libraryMetadataRefreshCommand,
  libraryMetadataUndoCommand,
  libraryMetadataWriteCommand,
  libraryOrganiseCommand,
  libraryReviewAcceptCommand,
  libraryReviewCommand,
  libraryReviewNeverCommand,
  libraryReviewRejectCommand,
  libraryReviewSearchCommand,
  libraryScanCommand,
  libraryScansCommand,
  libraryShowCommand,
  libraryStatsCommand,
  libraryTagRepairCommand,
  libraryTitleCommand,
  libraryTrackCommand,
  libraryUndoCommand,
} from "./commands/library.js";
import {
  downloadsApplyFoldersCommand,
  downloadsClientsCommand,
  downloadsFoldersCommand,
  downloadsGrabCommand,
  downloadsHistoryCommand,
  downloadsQueueCommand,
  downloadsShowCommand,
} from "./commands/downloads.js";
import { policiesListCommand, policiesShowCommand } from "./commands/policies.js";
import {
  providersAddCommand,
  providersArchiveCommand,
  providersDisableCommand,
  providersEnableCommand,
  providersImplementationsCommand,
  providersListCommand,
  providersShowCommand,
  providersTestCommand,
  providersUpdateCommand,
} from "./commands/providers.js";
import {
  qbitCategoriesCommand,
  qbitCreateCategoryCommand,
  qbitEnsureCategoryCommand,
  qbitProbeCommand,
  qbitQueueCommand,
  qbitSetCategoryCommand,
} from "./commands/qbit.js";
import { searchCommand } from "./commands/search.js";
import {
  settingsApplyCommand,
  settingsPreviewCommand,
  settingsExportCommand,
  settingsGetCommand,
  settingsHistoryCommand,
  settingsListCommand,
  settingsResetCommand,
  settingsSetCommand,
} from "./commands/settings.js";
import {
  dashboardCommand,
  diagnosticsCommand,
  featuresCommand,
  healthCommand,
  overviewCommand,
  versionCommand,
} from "./commands/system.js";
import {
  tasteAcceptCommand,
  tasteAddGenreCommand,
  tasteBlockCommand,
  tasteCatalogueCommand,
  tasteInboxCommand,
  tasteArtistCommand,
  tasteLookupCommand,
  tasteRejectCommand,
  tasteRemoveGenreCommand,
  tasteSeedCommand,
  tasteSetCommand,
  tasteShowCommand,
  tasteSyncJellyfinCommand,
  tasteUnblockCommand,
  tasteUnseedCommand,
} from "./commands/taste.js";
import {
  tokensCreateCommand,
  tokensListCommand,
  tokensRevokeCommand,
  tokensScopesCommand,
} from "./commands/tokens.js";
import {
  securityEncryptionAdoptCommand,
  securityEncryptionRotateCommand,
  securityEncryptionSealCommand,
  securityEncryptionStatusCommand,
  securityEncryptionVerifyCommand,
} from "./commands/security.js";
import {
  wantedAcquireCommand,
  wantedAddCommand,
  wantedGrabCommand,
  wantedBulkCommand,
  wantedDomainsCommand,
  wantedListCommand,
  wantedRemoveCommand,
  wantedRunCommand,
  wantedSetQualityCommand,
  wantedSetStateCommand,
} from "./commands/wanted.js";
import {
  discoverAvailabilityCommand,
  discoverBrowseCommand,
  discoverDetailsCommand,
  discoverDismissCommand,
  discoverFetchCommand,
  discoverMusicCommand,
  discoverSearchCommand,
  discoverShelfCommand,
  discoverWantCommand,
} from "./commands/discover.js";

export const COMMANDS: readonly CommandDefinition[] = [
  commandsCommand,
  helpCommand,

  healthCommand,
  versionCommand,
  featuresCommand,
  overviewCommand,
  dashboardCommand,
  diagnosticsCommand,

  authStatusCommand,

  libraryAdoptCommand,
  libraryBackfillCommand,
  libraryCatalogCommand,
  libraryEnrichCommand,
  libraryEpisodesCommand,
  libraryImportCommand,
  libraryListCommand,
  libraryMetadataCommand,
  libraryMetadataRefreshCommand,
  libraryMetadataUndoCommand,
  libraryMetadataWriteCommand,
  libraryOrganiseCommand,
  libraryReviewAcceptCommand,
  libraryReviewCommand,
  libraryReviewNeverCommand,
  libraryReviewRejectCommand,
  libraryReviewSearchCommand,
  libraryScansCommand,
  libraryScanCommand,
  libraryShowCommand,
  libraryStatsCommand,
  libraryTagRepairCommand,
  libraryTitleCommand,
  libraryTrackCommand,
  libraryUndoCommand,

  downloadsQueueCommand,
  downloadsHistoryCommand,
  downloadsShowCommand,
  downloadsGrabCommand,
  downloadsClientsCommand,
  downloadsFoldersCommand,
  downloadsApplyFoldersCommand,

  policiesListCommand,
  policiesShowCommand,

  wantedDomainsCommand,
  wantedListCommand,
  wantedAddCommand,
  wantedRunCommand,
  wantedAcquireCommand,
  wantedGrabCommand,
  wantedSetStateCommand,
  wantedSetQualityCommand,
  wantedBulkCommand,
  wantedRemoveCommand,

  discoverBrowseCommand,
  discoverShelfCommand,
  discoverDetailsCommand,
  discoverMusicCommand,
  discoverSearchCommand,
  discoverAvailabilityCommand,
  discoverFetchCommand,
  discoverWantCommand,
  discoverDismissCommand,

  integrationsListCommand,
  integrationsImplementationsCommand,
  integrationsMusicBrainzCommand,
  integrationsAddCommand,
  integrationsUpdateCommand,
  integrationsTestCommand,
  integrationsRefreshCommand,
  integrationsSearchCommand,
  integrationsUsersCommand,
  integrationsPlaylistsCommand,
  integrationsPlaylistsSyncCommand,
  integrationsRemoveCommand,

  providersListCommand,
  providersShowCommand,
  providersAddCommand,
  providersUpdateCommand,
  providersEnableCommand,
  providersDisableCommand,
  providersArchiveCommand,
  providersTestCommand,
  providersImplementationsCommand,

  jobsListCommand,
  jobsConfigureCommand,
  jobsRunsCommand,
  jobsRunCommand,
  jobsStartCommand,
  jobsStopCommand,
  qbitProbeCommand,
  qbitQueueCommand,
  qbitCategoriesCommand,
  qbitCreateCategoryCommand,
  qbitEnsureCategoryCommand,
  qbitSetCategoryCommand,

  searchCommand,
  parseCommand,
  artworkCacheCommand,
  artworkFetchCommand,
  artworkPruneCommand,
  metadataProvidersCommand,
  subtitlesProvidersCommand,
  subtitlesLookupCommand,
  subtitlesFetchCommand,
  subtitlesRunsCommand,
  subtitlesUndoCommand,
  metadataSearchCommand,
  metadataEntityCommand,
  metadataAliasesCommand,
  decideComparatorCommand,

  decisionsListCommand,
  decisionsShowCommand,
  decisionsRecordCommand,
  decisionsEvaluateCommand,

  eventsListCommand,
  eventsStreamCommand,
  eventsPruneCommand,

  importPlanCommand,
  importApplyCommand,
  importHeldCommand,
  importSweepCommand,
  recoveryListCommand,
  recoveryRestoreCommand,
  recoveryPruneCommand,
  sitesListCommand,
  definitionsListCommand,
  definitionsShowCommand,
  definitionsAddCommand,
  definitionsRemoveCommand,
  definitionsTestCommand,
  setupStatusCommand,
  setupRootsCommand,
  setupFoldersCommand,
  setupStorageCommand,
  setupVerifyCommand,
  setupScanCommand,
  setupLibrariesCommand,
  setupClientPathsCommand,
  setupDiscoverableCommand,
  setupNetworkCommand,
  setupDetectCommand,
  setupImportPreviewCommand,
  setupImportCommand,

  storageListCommand,
  storageShowCommand,
  storageAddCommand,
  storageRefreshCommand,
  storageForgetCommand,
  storageBrowseCommand,
  storageMountPlanCommand,
  storageMountsCommand,
  storageCheckCommand,

  mediaListCommand,

  notificationsStatusCommand,
  notificationsTestCommand,

  tokensListCommand,
  tokensCreateCommand,
  tokensRevokeCommand,
  tokensScopesCommand,

  securityEncryptionStatusCommand,
  securityEncryptionVerifyCommand,
  securityEncryptionSealCommand,
  securityEncryptionRotateCommand,
  securityEncryptionAdoptCommand,

  settingsListCommand,
  settingsGetCommand,
  settingsSetCommand,
  settingsResetCommand,
  settingsHistoryCommand,
  settingsExportCommand,
  settingsApplyCommand,
  settingsPreviewCommand,

  backupExportCommand,
  backupPreviewCommand,
  backupImportCommand,

  tasteShowCommand,
  tasteCatalogueCommand,
  tasteAddGenreCommand,
  tasteRemoveGenreCommand,
  tasteSetCommand,
  tasteLookupCommand,
  tasteArtistCommand,
  tasteSeedCommand,
  tasteUnseedCommand,
  tasteBlockCommand,
  tasteUnblockCommand,
  tasteInboxCommand,
  tasteAcceptCommand,
  tasteRejectCommand,
  tasteSyncJellyfinCommand,

  logsListCommand,
  logsStatsCommand,

  pluginsListCommand,
  pluginsValidateCommand,
  pluginsInstallCommand,
  pluginsActivateCommand,
  pluginsDeactivateCommand,
  pluginsRunCommand,
  pluginsStopCommand,
  pluginsStatusCommand,
  pluginsRemoveCommand,
  pluginsAnalysisCommand,
];

export interface CommandMatch {
  definition: CommandDefinition;
  /** How many argv tokens the command name consumed. */
  consumed: number;
}

/** Longest match wins so `settings history` never falls back to a shorter name. */
export function findCommand(tokens: readonly string[]): CommandMatch | null {
  let best: CommandMatch | null = null;

  for (const definition of COMMANDS) {
    const words = definition.name.split(" ");
    if (words.length > tokens.length) continue;
    if (!words.every((word, index) => tokens[index] === word)) continue;
    if (best === null || words.length > best.consumed) {
      best = { definition, consumed: words.length };
    }
  }

  return best;
}

/** Commands sharing a prefix, for "policies needs a subcommand" errors. */
export function commandsUnder(prefix: string): readonly CommandDefinition[] {
  return COMMANDS.filter((definition) => definition.name.startsWith(`${prefix} `));
}
