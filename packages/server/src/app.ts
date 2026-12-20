/**
 * The HTTP surface: a JSON API over the core, plus the built UI.
 *
 * Deliberately not a framework. Routes are matched explicitly, errors are
 * values, and every unfinished area is declared by `/api/features` rather than
 * implied by an empty page.
 *
 * This module is the composition entry point. The cohesive pieces live under
 * `./app/`: dependency composition, the access-log/error middleware, the
 * auth/origin guard, route mounting groups, and static/SPA hosting. The router
 * handlers stay imported here because the drift check enumerates the mounted
 * routers from this file.
 */

import { handleMetrics } from "./metrics.js";
import { handleDashboard } from "./dashboard.js";
import { handleSystemRoutes, handleDiagnosticsRoutes } from "./system-routes.js";
import { handleRecordRoutes } from "./record-routes.js";
import { handleSettingsRoutes } from "./settings-routes.js";
import { handlePluginRoutes } from "./plugin-routes.js";
import { handleWanted } from "./wanted.js";
import { handleDiscover } from "./discover.js";
import { handleIntegrations } from "./integrations.js";
import { handleQbit } from "./qbit.js";
import { handleDownloadFolders } from "./download-folders.js";
import { handleJobs } from "./jobs.js";
import { handleCompat } from "./compat.js";
import { handleSearch } from "./search.js";
import { handleParse } from "./parse.js";
import { handleMetadata } from "./metadata.js";
import { handleSubtitles } from "./subtitles.js";
import { handleDecide } from "./decide.js";
import { handleAuthStatus } from "./auth.js";
import { handleDownloads } from "./downloads.js";
import { handleAcquisition } from "./acquisition.js";
import { handleTaste } from "./taste.js";
import { handleLibrary } from "./library.js";
import { handleLibraryCatalog } from "./library-catalog.js";
import { handleArtworkCache } from "./artwork-cache.js";
import { handleRadio } from "./radio.js";
import { handleLibraryScan } from "./library-scan.js";
import { handleLibraryAdopt } from "./library-adopt.js";
import { handleLibraryOrganise } from "./library-organise.js";
import { handleLibraryTagRepair } from "./library-tag-repair.js";
import { handleProviders } from "./providers.js";
import { handleStorage } from "./storage.js";
import { handleSites } from "./sites.js";
import { handleSetup } from "./setup.js";
import { handleSecurity } from "./security.js";
import { handleNotifications } from "./notifications.js";
import { handleMedia } from "./media.js";
import { handleTokens } from "./tokens.js";
import { handleImport } from "./import.js";
import { handleHeld } from "./held.js";
import { handleRecovery } from "./recovery.js";
import { handleEventCleanup } from "./events-cleanup.js";
import { handleBackup } from "./backup.js";
import { handleDefinitions } from "./definitions.js";
import { handleEventsStream } from "./events-stream.js";
import { handleEventsTicket } from "./events-ticket.js";
import { composeApp } from "./app/composition.js";
import { dispatchRequest } from "./app/dispatch.js";
import type { AppOptions } from "./app/options.js";
import { createRequestHandler } from "./app/request-handler.js";
import type { Handler, MountedHandlers } from "./app/types.js";

export type { AppOptions };

export function createApp(options: AppOptions = {}): Handler {
  const deps = composeApp(options);
  const handlers: MountedHandlers = {
    metrics: handleMetrics,
    tokens: handleTokens,
    eventsTicket: handleEventsTicket,
    authStatus: handleAuthStatus,
    system: handleSystemRoutes,
    diagnostics: handleDiagnosticsRoutes,
    dashboard: handleDashboard,
    plugin: handlePluginRoutes,
    backup: handleBackup,
    settings: handleSettingsRoutes,
    record: handleRecordRoutes,
    eventsStream: handleEventsStream,
    wanted: handleWanted,
    discover: handleDiscover,
    integrations: handleIntegrations,
    qbit: handleQbit,
    downloadFolders: handleDownloadFolders,
    jobs: handleJobs,
    compat: handleCompat,
    search: handleSearch,
    parse: handleParse,
    security: handleSecurity,
    metadata: handleMetadata,
    subtitles: handleSubtitles,
    decide: handleDecide,
    taste: handleTaste,
    acquisition: handleAcquisition,
    downloads: handleDownloads,
    libraryScan: handleLibraryScan,
    libraryAdopt: handleLibraryAdopt,
    libraryOrganise: handleLibraryOrganise,
    libraryTagRepair: handleLibraryTagRepair,
    artworkCache: handleArtworkCache,
    radio: handleRadio,
    libraryCatalog: handleLibraryCatalog,
    library: handleLibrary,
    providers: handleProviders,
    storage: handleStorage,
    sites: handleSites,
    setup: handleSetup,
    notifications: handleNotifications,
    media: handleMedia,
    importRoutes: handleImport,
    held: handleHeld,
    recovery: handleRecovery,
    eventCleanup: handleEventCleanup,
    definitions: handleDefinitions,
  };
  return createRequestHandler(options.log, deps.logger, (request, response) =>
    dispatchRequest(request, response, deps, handlers),
  );
}
