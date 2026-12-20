/**
 * Shared handler types for the app composition.
 *
 * The router handlers stay imported by `app.ts`, because the drift check
 * enumerates the mounted routers from that file. This module only mirrors their
 * signatures so the route groups can receive them without importing the routers
 * again.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { handleAuthStatus } from "../auth.js";
import type { handleAcquisition } from "../acquisition.js";
import type { handleArtworkCache } from "../artwork-cache.js";
import type { handleBackup } from "../backup.js";
import type { handleCompat } from "../compat.js";
import type { handleDashboard } from "../dashboard.js";
import type { handleDecide } from "../decide.js";
import type { handleDefinitions } from "../definitions.js";
import type { handleDiscover } from "../discover.js";
import type { handleDownloadFolders } from "../download-folders.js";
import type { handleDownloads } from "../downloads.js";
import type { handleEventCleanup } from "../events/cleanup.js";
import type { handleEventsStream } from "../events/stream.js";
import type { handleEventsTicket } from "../events/ticket.js";
import type { handleHeld } from "../held.js";
import type { handleImport } from "../import.js";
import type { handleIntegrations } from "../integrations.js";
import type { handleJobs } from "../jobs.js";
import type { handleLibraryAdopt } from "../library-adopt.js";
import type { handleLibraryCatalog } from "../library-catalog.js";
import type { handleLibraryOrganise } from "../library-organise.js";
import type { handleLibraryScan } from "../library-scan.js";
import type { handleLibraryTagRepair } from "../library-tag-repair.js";
import type { handleLibrary } from "../library.js";
import type { handleMedia } from "../media.js";
import type { handleMetadata } from "../metadata.js";
import type { handleMetrics } from "../metrics.js";
import type { handleNotifications } from "../notifications.js";
import type { handleParse } from "../parse.js";
import type { handlePluginRoutes } from "../plugin-routes.js";
import type { handleProviders } from "../providers.js";
import type { handleQbit } from "../qbit.js";
import type { handleRadio } from "../radio.js";
import type { handleRecordRoutes } from "../record-routes.js";
import type { handleRecovery } from "../recovery.js";
import type { handleSearch } from "../search.js";
import type { handleSecurity } from "../security.js";
import type { handleSettingsRoutes } from "../settings-routes.js";
import type { handleSetup } from "../setup.js";
import type { handleSites } from "../sites.js";
import type { handleStorage } from "../storage.js";
import type { handleSubtitles } from "../subtitles.js";
import type { handleDiagnosticsRoutes, handleSystemRoutes } from "../system-routes.js";
import type { handleTaste } from "../taste.js";
import type { handleTokens } from "../tokens.js";
import type { handleWanted } from "../wanted.js";

export type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

export interface MountedHandlers {
  metrics: typeof handleMetrics;
  tokens: typeof handleTokens;
  eventsTicket: typeof handleEventsTicket;
  authStatus: typeof handleAuthStatus;
  system: typeof handleSystemRoutes;
  diagnostics: typeof handleDiagnosticsRoutes;
  dashboard: typeof handleDashboard;
  plugin: typeof handlePluginRoutes;
  backup: typeof handleBackup;
  settings: typeof handleSettingsRoutes;
  record: typeof handleRecordRoutes;
  eventsStream: typeof handleEventsStream;
  wanted: typeof handleWanted;
  discover: typeof handleDiscover;
  integrations: typeof handleIntegrations;
  qbit: typeof handleQbit;
  downloadFolders: typeof handleDownloadFolders;
  jobs: typeof handleJobs;
  compat: typeof handleCompat;
  search: typeof handleSearch;
  parse: typeof handleParse;
  security: typeof handleSecurity;
  metadata: typeof handleMetadata;
  subtitles: typeof handleSubtitles;
  decide: typeof handleDecide;
  taste: typeof handleTaste;
  acquisition: typeof handleAcquisition;
  downloads: typeof handleDownloads;
  libraryScan: typeof handleLibraryScan;
  libraryAdopt: typeof handleLibraryAdopt;
  libraryOrganise: typeof handleLibraryOrganise;
  libraryTagRepair: typeof handleLibraryTagRepair;
  artworkCache: typeof handleArtworkCache;
  radio: typeof handleRadio;
  libraryCatalog: typeof handleLibraryCatalog;
  library: typeof handleLibrary;
  providers: typeof handleProviders;
  storage: typeof handleStorage;
  sites: typeof handleSites;
  setup: typeof handleSetup;
  notifications: typeof handleNotifications;
  media: typeof handleMedia;
  importRoutes: typeof handleImport;
  held: typeof handleHeld;
  recovery: typeof handleRecovery;
  eventCleanup: typeof handleEventCleanup;
  definitions: typeof handleDefinitions;
}
