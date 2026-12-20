/**
 * The HTTP surface: a JSON API over the core, plus the built UI.
 *
 * Deliberately not a framework. Routes are matched explicitly, errors are
 * values, and every unfinished area is declared by `/api/features` rather than
 * implied by an empty page.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  appendEvent,
  createPolicies,
  CONFIG,
  ProviderService,
  TokenStore,
  storageStore,
  effectiveSettings,
  isMediaPath,
  MUSICBRAINZ_PROVIDER_ID,
  userVersion,
  loggerFor,
  SearchService,
  type Logger,
  type Policies,
  type SiteSearch,
} from "@freebootarr/core";
import {
  HEADER_CONTENT_LENGTH,
  HEADER_CONTENT_TYPE,
  HttpError,
  booleanParam,
  isRecord,
  requireMethod,
  send,
} from "./http.js";
import { applyLogSettings } from "./log-settings.js";
import { mutationOriginRefusal } from "./origin.js";
import { handleMetrics } from "./metrics.js";
import { handleDashboard } from "./dashboard.js";
import { handleSystemRoutes, handleDiagnosticsRoutes } from "./system-routes.js";
import { handleRecordRoutes } from "./record-routes.js";
import { handleSettingsRoutes } from "./settings-routes.js";
import { handlePluginRoutes } from "./plugin-routes.js";
import { PluginAdmin } from "./plugin-admin.js";
import {
  defaultPluginHostDeps,
  type PluginHostDeps,
} from "./plugin-host.js";
import { resolveUiDir, serveStatic } from "./static.js";
import { resolveSubjectUrl } from "./subject-url.js";
import { defaultWantedDeps, handleWanted, type WantedDeps } from "./wanted.js";
import {
  discoverDepsFor,
  handleDiscover,
  type DiscoverDeps,
} from "./discover.js";
import { handleIntegrations } from "./integrations.js";
import { handleQbit } from "./qbit.js";
import { handleDownloadFolders } from "./download-folders.js";
import { defaultJobsDeps, handleJobs, type JobsDeps } from "./jobs.js";
import { applyJobSettings } from "./job-settings.js";
import { defaultCompatDeps, handleCompat, type CompatDeps } from "./compat.js";
import { handleSearch } from "./search.js";
import { handleParse } from "./parse.js";
import { defaultMetadataDeps, handleMetadata, type MetadataDeps } from "./metadata.js";
import {
  defaultSubtitleDeps,
  handleSubtitles,
  type SubtitleDeps,
} from "./subtitles.js";
import { handleDecide } from "./decide.js";
import { callerOf, createAuth, handleAuthStatus } from "./auth.js";
import { defaultDownloadsDeps, handleDownloads, type DownloadsDeps } from "./downloads.js";
import {
  defaultAcquisitionDeps,
  handleAcquisition,
  type AcquisitionDeps,
} from "./acquisition.js";
import { defaultTasteDeps, handleTaste, type TasteDeps } from "./taste.js";
import { handleLibrary, type LibraryDeps } from "./library.js";
import {
  handleLibraryCatalog,
  type LibraryCatalogDeps,
} from "./library-catalog.js";
import {
  defaultArtworkCacheDeps,
  handleArtworkCache,
  type ArtworkCacheDeps,
} from "./artwork-cache.js";
import { defaultRadioDeps, handleRadio, type RadioDeps } from "./radio.js";
import {
  defaultLibraryScanDeps,
  handleLibraryScan,
  type LibraryScanDeps,
} from "./library-scan.js";
import { autoImportScan } from "./library-auto-import.js";
import { enrichScreenSubject, writeScreenSubjects } from "./screen-metadata.js";
import {
  defaultLibraryAdoptDeps,
  handleLibraryAdopt,
  type LibraryAdoptDeps,
} from "./library-adopt.js";
import {
  defaultLibraryOrganiseDeps,
  handleLibraryOrganise,
  type LibraryOrganiseDeps,
} from "./library-organise.js";
import { createLibraryMetadataComposition } from "./library-metadata.js";
import {
  defaultLibraryTagRepairDeps,
  handleLibraryTagRepair,
  type LibraryTagRepairDeps,
} from "./library-tag-repair.js";
import { handleProviders, type ProviderDeps } from "./providers.js";
import { handleStorage, type StorageDeps } from "./storage.js";
import { handleSites, type SiteDeps } from "./sites.js";
import { defaultSetupDeps, handleSetup, type SetupDeps } from "./setup.js";
import { defaultSecurityDeps, handleSecurity, type SecurityDeps } from "./security.js";
import { handleNotifications } from "./notifications.js";
import { handleMedia } from "./media.js";
import { handleTokens, type TokenDeps } from "./tokens.js";
import { handleImport } from "./import.js";
import { handleHeld } from "./held.js";
import { handleRecovery } from "./recovery.js";
import { handleEventCleanup } from "./events-cleanup.js";
import { handleBackup } from "./backup.js";
import { handleDefinitions } from "./definitions.js";
import { handleEventsStream } from "./events-stream.js";
import {
  createEventsTicketStore,
  handleEventsTicket,
  ticketAdmitsStream,
} from "./events-ticket.js";
import {
  catalogKeyOf,
  catalogKeyOfWanted,
  getLibraryEntry,
  getLibraryScan,
  libraryStats,
  listLibraryEntries,
  selectCatalogGroups,
  selectCompatEpisodeMonitors,
  pageEpisodeInventory,
  selectSubjectPolicies,
  selectSubjectMetadata,
  selectSubjectMetadataByKey,
  selectSubjectPolicy,
  acceptMetadataCandidate,
  writeSubjectPolicy,
  selectMetadataCandidates,
  selectMetadataCandidate,
  decideMetadataCandidate,
  metadataSummary,
  researchMetadataCandidates,
  undoLibraryMetadataWrite,
  runLibraryBackfill,
  acquisitionEnabled,
  insertMetadataCandidates,
  recordMetadataRefreshRun,
} from "@freebootarr/core";
import type { AuthGuard } from "./auth.js";
import type { EventsTicketStore } from "./events-ticket.js";

export interface AppOptions {
  /** Isolated registries for tests; defaults to a fresh set per app. */
  policies?: Policies;
  log?: (line: string) => void;
  /** Static root; `null` disables the UI. Defaults to resolving the build. */
  uiDir?: string | null;
  /** Injectable so a test can capture the access line; defaults to the process root. */
  logger?: Logger;
  /** Acquisition composition; a test injects its own store and clients. */
  acquisition?: AcquisitionDeps;
  /** Taste provider map; a test injects a provider with a fake transport. */
  taste?: TasteDeps;
  /** Plugin host composition; a test injects its own admin and records spawns. */
  pluginHost?: PluginHostDeps;
  /** The queue's store; a test injects the one its manager writes to. */
  downloads?: DownloadsDeps;
  /** The scheduler; a test injects wired jobs with fake clients. */
  jobs?: JobsDeps;
  /** Discover composition; a test injects a clock or a wanted store. */
  discover?: Partial<DiscoverDeps>;
  /** Wanted sources and store; a test can run discovery without external providers. */
  wanted?: WantedDeps;
  /**
   * The metadata provider map; a test injects a provider with a fake transport.
   *
   * Without it, `handleMetadata` falls back to the process resolver, so a
   * *configured* provider's search and entity routes could not be driven over
   * HTTP at all — only the provider list and the unavailable reasoning were
   * reachable, which is why `e2e-parse-metadata` stops there. The default is
   * still the real resolver, so production is unchanged.
   */
  metadata?: MetadataDeps;
  /** Subtitle providers and routes; a test injects a fake provider. */
  subtitles?: SubtitleDeps;
  /**
   * The encryption surface. A test injects a keyring-backed store so no spec
   * depends on the ambient state directory's key.
   */
  security?: SecurityDeps;
  /**
   * Setup-route overrides. A test injects the router transport so the check is
   * exercised over HTTP without touching a real LAN; anything omitted still comes
   * from `defaultSetupDeps()`.
   */
  setup?: Partial<SetupDeps>;
  /**
   * Storage-route overrides. A test injects the re-probe and the browse
   * transport so no spec touches a LAN; the store and anything omitted still
   * come from the process composition.
   */
  storage?: Partial<StorageDeps>;
  /** Scan composition; a test injects a scan that finishes synchronously. */
  libraryScan?: LibraryScanDeps;
  /** Adoption composition; a test injects its own recorder. */
  libraryAdopt?: LibraryAdoptDeps;
  /** Music cover lookup; a test injects a fake so no spec touches the archive. */
  coverArt?: { hasFront(releaseId: string): Promise<boolean> } | null;
  /** Organise composition; a test injects its own mover. */
  libraryOrganise?: LibraryOrganiseDeps;
  /** Tag-repair composition; a test injects its own writer. */
  libraryTagRepair?: LibraryTagRepairDeps;
  /** The artwork cache's routes; a test may inject a fake directory and transport. */
  artworkCache?: ArtworkCacheDeps;
  /** Radio catalogue and station routes; a test injects these instead of the network. */
  radio?: RadioDeps;
}

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  policies: Policies,
  pluginAdmin: PluginAdmin,
  pluginHost: PluginHostDeps,
  wanted: WantedDeps,
  auth: AuthGuard,
  authEnabled: () => boolean,
  eventsTickets: EventsTicketStore,
  downloads: DownloadsDeps,
  jobs: JobsDeps,
  acquisition: AcquisitionDeps,
  taste: TasteDeps,
  library: LibraryDeps,
  libraryCatalog: LibraryCatalogDeps,
  discover: DiscoverDeps,
  libraryScan: LibraryScanDeps,
  libraryAdopt: LibraryAdoptDeps,
  libraryOrganise: LibraryOrganiseDeps,
  libraryTagRepair: LibraryTagRepairDeps,
  artworkCache: ArtworkCacheDeps,
  radio: RadioDeps,
  providers: ProviderDeps,
  providerService: ProviderService,
  siteSearch: SiteSearch,
  siteDeps: SiteDeps,
  compatDeps: CompatDeps,
  storage: StorageDeps,
  tokens: TokenDeps,
  logger: Logger,
  uiDir: string | null,
  metadataDeps: MetadataDeps,
  subtitleDeps: SubtitleDeps,
  setupDeps: SetupDeps | undefined,
  securityDeps: SecurityDeps,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname;
  const method = request.method ?? "GET";

  if (path === "/health") {
    if (!requireMethod(request, response, ["GET"])) return;
    send(response, 200, { ok: true, schema: userVersion() });
    return;
  }

  // The scrape endpoint is mounted before the blanket guard because it carries
  // its own: it is opt-in, and with authentication on it asks the same token
  // authority every `/api` route does.
  if (handleMetrics(request, response, url, { auth })) return;

  // Token routes come first and guard themselves per route: the one that mints
  // the first token cannot require a token, so a blanket guard in front of them
  // would make the feature unreachable on a fresh install.
  if (await handleTokens(request, response, url, path, method, tokens)) return;

  // Also before the blanket guard: that guard derives scope from the method, so
  // it would check a ticket mint as `write` and refuse a read-only token the
  // right to stream rows it may already poll. The route guards itself with
  // `read` for the same reason.
  if (handleEventsTicket(request, response, url, path, method, { tickets: eventsTickets, auth })) {
    return;
  }

  // The status route answers before a client knows whether it needs a key, so
  // it sits above the blanket guard exactly like the ticket mint above it. It
  // obeys the same switch and never names a token the caller does not own.
  if (
    handleAuthStatus(request, response, url, path, method, {
      auth,
      enabled: authEnabled,
      tokens: tokens.store,
    })
  ) {
    return;
  }

  // The guard sits here, above every `/api/` route, and that placement is the
  // whole point. It used to sit further down, next to the router modules, which
  // left every hand-written route — features, settings, decisions, events, logs,
  // plugins, diagnostics — answering without a token even with auth switched on.
  // A guard that covers the routes added after it is not a guard.
  //
  // Only `/api/`: the dashboard is a static shell and must load before anyone
  // can paste a token into it. The guard resolves a fine grant from
  // `ROUTE_SCOPES` (logs, settings, plugins, tokens) and otherwise falls back to
  // this method scope: GET and HEAD read; everything else writes. The fallback
  // is what keeps a token minted before fine scopes existed working.
  if (path.startsWith("/api/")) {
    // Before the credential check: a cross-site write must be refused whether or
    // not this deployment requires a token, because the token window is the one
    // an attacker would otherwise use. See `origin.ts` for why each check is
    // there and which one the other two back up.
    const refusal = mutationOriginRefusal({
      method,
      host: typeof request.headers.host === "string" ? request.headers.host : null,
      origin: typeof request.headers.origin === "string" ? request.headers.origin : null,
      secFetchSite:
        typeof request.headers["sec-fetch-site"] === "string"
          ? request.headers["sec-fetch-site"]
          : null,
      hasBody:
        Number(request.headers[HEADER_CONTENT_LENGTH] ?? 0) > 0 ||
        request.headers["transfer-encoding"] !== undefined,
      contentType:
        typeof request.headers[HEADER_CONTENT_TYPE] === "string"
          ? request.headers[HEADER_CONTENT_TYPE]
          : null,
      baseUrl: effectiveSettings().general.base_url,
      allowBinary: path === "/api/backup/state/import",
    });
    if (refusal !== null) {
      appendEvent({
        type: "auth.origin_refused",
        actor: "core:auth",
        payload: {
          code: refusal.code,
          method,
          path,
          origin: typeof request.headers.origin === "string" ? request.headers.origin : null,
        },
      });
      throw new HttpError(403, refusal.message, { code: refusal.code });
    }

    const scope = method === "GET" || method === "HEAD" ? "read" : "write";
    // One exception, in one place: `GET /api/events/stream` with a valid ticket,
    // because EventSource cannot send an Authorization header. The ticket is
    // spent here, so nothing else can reuse it.
    const streamAdmitted = ticketAdmitsStream(
      eventsTickets,
      url,
      path,
      method,
      authEnabled(),
    );
    if (!streamAdmitted && !auth.guard(request, response, url, scope)) return;
  }
  const actor = path.startsWith("/api/") ? callerOf(request, authEnabled).actor : "ui:local";

  const onSettingsApplied = (): void => {
    applyLogSettings();
    applyJobSettings(jobs.scheduler);
  };

  if (await handleSystemRoutes(request, response, url, path, method, { policies })) return;

  if (await handleDashboard(request, response, url, path, method, { jobs, wanted })) return;

  if (await handleDiagnosticsRoutes(request, response, url, path, method, { policies })) return;

  if (
    await handlePluginRoutes(request, response, url, path, method, {
      admin: pluginAdmin,
      host: pluginHost,
      actor,
    })
  ) {
    return;
  }

  if (
    await handleBackup(request, response, url, path, method, actor, {
      providers: providerService.store,
      onSettingsApplied,
    })
  ) {
    return;
  }

  if (
    await handleSettingsRoutes(request, response, url, path, method, {
      actor,
      onSettingsApplied,
    })
  ) {
    return;
  }

  if (await handleRecordRoutes(request, response, url, path, method, { policies })) return;

  // Router modules own their own paths and answer false when it is not theirs.
  if (
    await handleEventsStream(request, response, url, path, method, {
      pollMs: CONFIG.events.streamPollMs.default,
      heartbeatMs: CONFIG.events.streamHeartbeatMs.default,
      maxPendingEvents: CONFIG.events.streamQueueMax.default,
      pageSize: CONFIG.events.streamPageSize.default,
      retryMs: CONFIG.events.streamRetryMs.default,
      logger,
    })
  ) {
    return;
  }
  if (
    await handleWanted(
      request, response, url, path, method, wanted,
      (text) => resolveSubjectUrl(metadataDeps, text),
      actor,
    )
  ) {
    return;
  }
  if (await handleDiscover(request, response, url, path, method, discover, actor)) return;
  if (await handleIntegrations(request, response, url, path, method, providerService, actor)) return;
  if (await handleQbit(request, response, url, path, method, providerService)) return;
  if (await handleDownloadFolders(request, response, url, path, method, providerService, actor)) return;
  if (await handleJobs(request, response, url, path, method, jobs)) return;
  // Mounted last: the compat surface claims `/api/v3/...` and must not shadow
  // one of our own routes.
  if (await handleCompat(request, response, url, path, method, compatDeps)) return;
  if (await handleSearch(request, response, url, path, method, () => ({
    ...siteSearch.source(),
    logger,
  }))) return;
  if (await handleParse(request, response, url, path, method)) return;
  if (await handleSecurity(request, response, path, method, securityDeps)) return;
  if (await handleMetadata(request, response, url, path, method, metadataDeps)) return;
  if (await handleSubtitles(request, response, url, path, method, subtitleDeps, actor)) return;
  if (await handleDecide(request, response, url, path, method)) return;
  if (await handleTaste(request, response, url, path, method, { ...taste, actor })) return;
  if (await handleAcquisition(request, response, url, path, method, acquisition)) return;
  if (await handleDownloads(request, response, url, path, method, downloads)) return;
  if (await handleLibraryScan(request, response, url, path, method, libraryScan)) return;
  if (await handleLibraryAdopt(request, response, path, method, libraryAdopt)) return;
  if (await handleLibraryOrganise(request, response, path, method, libraryOrganise)) return;
  if (await handleLibraryTagRepair(request, response, path, method, libraryTagRepair)) return;
  if (await handleArtworkCache(request, response, url, path, method, artworkCache)) return;
  if (await handleRadio(request, response, url, path, method, radio)) return;
  if (
    await handleLibraryCatalog(
      request,
      response,
      url,
      path,
      method,
      libraryCatalog,
      actor,
    )
  ) {
    return;
  }
  if (handleLibrary(request, response, url, path, method, library)) return;
  if (await handleProviders(request, response, url, path, method, providers)) return;
  if (await handleStorage(request, response, url, path, method, storage)) return;
  if (await handleSites(request, response, url, path, method, siteDeps)) return;
  if (await handleSetup(request, response, url, path, method, setupDeps)) return;
  if (await handleNotifications(request, response, url, path, method)) return;
  if (await handleMedia(request, response, url, path, method)) return;
  if (await handleImport(request, response, url, path, method, { actor })) return;
  if (await handleHeld(request, response, url, path, method)) return;
  if (await handleRecovery(request, response, url, path, method, actor)) return;
  if (await handleEventCleanup(request, response, url, path, method, actor)) return;
  if (await handleDefinitions(request, response, url, path, method)) return;

  if (path.startsWith("/api/")) {
    throw new HttpError(404, "not found");
  }

  // `?json=1` keeps a machine-readable index for the API root without a UI.
  if (path === "/" && booleanParam(url, "json") === true) {
    send(response, 200, { name: "freebootarr-api", schema: userVersion() });
    return;
  }

  if (uiDir !== null && serveStatic(uiDir, path, method, response)) return;

  if (path === "/") {
    send(response, 200, {
      name: "freebootarr-api",
      schema: userVersion(),
      note: "the UI is not built; run npm run build to serve it",
      endpoints: ["/health", "/api"],
    });
    return;
  }

  throw new HttpError(404, "not found");
}

export function createApp(options: AppOptions = {}): Handler {
  const policies = options.policies ?? createPolicies();
  const pluginAdmin = new PluginAdmin();
  const pluginHost = options.pluginHost ?? defaultPluginHostDeps(pluginAdmin);
  const wanted = options.wanted ?? defaultWantedDeps();
  const downloads = options.downloads ?? defaultDownloadsDeps();
  const jobs = options.jobs ?? defaultJobsDeps();
  const taste = options.taste ?? defaultTasteDeps();
  const metadataDeps = options.metadata ?? defaultMetadataDeps();
  const subtitleDeps = options.subtitles ?? defaultSubtitleDeps();
  const securityDeps = options.security ?? defaultSecurityDeps();
  // One composition serves the HTTP routes, post-import passes and the
  // scheduled metadata-refresh job, so a background sweep and a click share
  // the same subject walk, provider and writer.
  const libraryMetadata = createLibraryMetadataComposition({
    metadata: metadataDeps,
    ...(options.coverArt === undefined ? {} : { coverArt: options.coverArt }),
  });
  // One service instance for the whole process: the registry owns the only
  // SQLite writer, and a second instance would open a second connection to the
  // same file for no reason.
  const providerService = new ProviderService();
  const providers = { backend: providerService };
  // One store over the process connection, like the provider registry: the
  // storage routes never open a database of their own. A test may inject the
  // scan and browse transports without replacing the store.
  const storage: StorageDeps = {
    configuredFolders: () => setupDeps.state.roots(),
    ...options.storage,
    store: options.storage?.store ?? storageStore(),
  };
  const library = {
    list: listLibraryEntries,
    get: getLibraryEntry,
    stats: libraryStats,
  };
  const discover: DiscoverDeps = {
    ...discoverDepsFor({ metadata: metadataDeps, store: () => wanted.store }),
    acquisition: () => acquisition,
    ...options.discover,
  };
  const libraryCatalog: LibraryCatalogDeps = {
    groups: selectCatalogGroups,
    wantedRevision: () => wanted.store.revision(),
    wanted: (catalogKey) =>
      wanted.store
        .listWhere((item) => catalogKey === undefined || catalogKeyOfWanted(item) === catalogKey)
        .map((item) => ({
          mediaType: item.mediaType,
          subjectKind: item.subjectKind,
          subjectId: item.subjectId,
          subjectName: item.subjectName,
          state: item.state,
          updatedAt: item.updatedAt,
        })),
    policies: selectSubjectPolicies,
    metadata: selectSubjectMetadata,
    metadataByKey: selectSubjectMetadataByKey,
    acceptCandidate: (input) => acceptMetadataCandidate(input),
    filesFor: (title) => {
      // A title detail is a convenience view; the paged Files route remains
      // the full ledger. The max page keeps a season from loading unbounded.
      const page = listLibraryEntries({
        mediaType: title.mediaType,
        text: title.subjectId,
        limit: CONFIG.list.maxLimit.default,
        offset: 0,
      });
      const matches =
        title.mediaType === "tv"
          ? page.entries.filter(
              (entry) =>
                entry.subjectId === title.subjectId ||
                entry.subjectId.startsWith(`${title.subjectId}:`),
            )
          : page.entries.filter(
              (entry) =>
                entry.subjectKind === title.subjectKind && entry.subjectId === title.subjectId,
            );
      // The title drawer shows what was watched or listened to; NFO, artwork
      // and subtitle rows remain in the paged Files ledger.
      return matches.filter((entry) => isMediaPath(entry.path));
    },
    policy: selectSubjectPolicy,
    writePolicy: writeSubjectPolicy,
    candidates: selectMetadataCandidates,
    candidate: selectMetadataCandidate,
    decideCandidate: decideMetadataCandidate,
    summary: metadataSummary,
    providers: () => {
      const fanart = metadataDeps.fanarttv;
      return [
        ...[...(metadataDeps.providers?.keys() ?? [])].map((id) => ({
          id,
          available: true,
          reason: null,
        })),
        ...(metadataDeps.unavailable ?? []).map((entry) => ({
          id: entry.providerId,
          available: false,
          reason: entry.reason,
        })),
        ...(fanart === undefined
          ? []
          : [
              {
                id: "fanarttv",
                available: fanart !== null,
                reason:
                  fanart !== null
                    ? null
                    : "Optional. Set a Fanart.tv API key under Settings → Providers → Metadata to add banners, clearart, disc art and landscapes.",
              },
            ]),
        { id: "cover-art-archive", available: true, reason: null },
      ];
    },
    recordRefreshRun: recordMetadataRefreshRun,
    refresh: libraryMetadata.refresh,
    research: (researchOptions) =>
      researchMetadataCandidates(
        {
          screen: libraryMetadata.screen,
          addCandidates: insertMetadataCandidates,
          now: () => new Date().toISOString(),
        },
        researchOptions,
      ),
    writeNfoArtwork: libraryMetadata.write,
    undoMetadataWrite: (runId, undoOptions) =>
      undoLibraryMetadataWrite(runId, {
        dryRun: undoOptions.dryRun,
        actor: undoOptions.actor,
        ...(undoOptions.catalogKey === undefined ? {} : { catalogKey: undoOptions.catalogKey }),
      }),
    episodes: (query) => {
      const entries: import("@freebootarr/core").LibraryEntry[] = [];
      let offset = 0;
      for (let page = 0; page < 20; page += 1) {
        const result = listLibraryEntries({ mediaType: "tv", limit: 500, offset });
        entries.push(...result.entries);
        if (result.entries.length < result.limit) break;
        offset += result.limit;
      }
      const inventory = pageEpisodeInventory(entries, query);
      const overrides = new Map<string, Map<string, boolean>>();
      for (const record of selectCompatEpisodeMonitors()) {
        let map = overrides.get(record.seriesKey);
        if (map === undefined) {
          map = new Map();
          overrides.set(record.seriesKey, map);
        }
        map.set(record.episodeKey, record.monitored);
      }
      const monitoredBySeries = new Map<string, boolean>();
      const monitored = (seriesKey: string): boolean => {
        const cached = monitoredBySeries.get(seriesKey);
        if (cached !== undefined) return cached;
        const policy = selectSubjectPolicy(catalogKeyOf("tv", "series", seriesKey));
        const value = policy !== null && (policy.tracking === "future" || policy.tracking === "all");
        monitoredBySeries.set(seriesKey, value);
        return value;
      };
      return {
        ...inventory,
        items: inventory.items.map((item) => ({
          ...item,
          monitored:
            overrides.get(item.seriesKey)?.get(item.subjectId) ?? monitored(item.seriesKey),
        })),
      };
    },
    backfill: (backfillOptions) =>
      runLibraryBackfill(
        {
          policies: (mediaType) =>
            selectSubjectPolicies().filter(
              (policy) => mediaType === undefined || policy.mediaType === mediaType,
            ),
          wanted: () => wanted.store.list(),
          owned: (catalogKey) =>
            selectCatalogGroups(undefined, catalogKey).some((group) => group.fileCount > 0),
          subjectName: (policy) => {
            const metadata = selectSubjectMetadataByKey(policy.catalogKey);
            if (metadata !== null) return metadata.name;
            const group = selectCatalogGroups(policy.mediaType, policy.catalogKey)[0];
            return group?.subjectName ?? policy.subjectId;
          },
          acquisitionEnabled: (mediaType) =>
            acquisitionEnabled(mediaType, effectiveSettings()),
          addWanted: (inputs, actor) => wanted.store.addMany(inputs, actor),
        },
        backfillOptions,
      ),
    now: () => new Date().toISOString(),
  };
  const adoptDeps = options.libraryAdopt ?? defaultLibraryAdoptDeps();
  const autoImport = {
    adopt: adoptDeps.adopt.bind(adoptDeps),
    refresh: libraryCatalog.refresh.bind(libraryCatalog),
    recordRefreshRun: libraryCatalog.recordRefreshRun.bind(libraryCatalog),
    writeScreenMedia: (input: {
      readonly catalogKeys: readonly string[];
      readonly actor: string;
      readonly at: string;
    }) =>
      writeScreenSubjects(input.catalogKeys, {
        actor: input.actor,
        now: () => input.at,
      }),
  };
  const libraryAdopt: LibraryAdoptDeps =
    options.libraryAdopt ??
    {
      ...adoptDeps,
      onAdopted: async (result) => {
        const screenKeys = result.items.flatMap((item) => {
          if (item.action !== "adopted" || item.entry === null) return [];
          const key = catalogKeyOf(
            item.entry.mediaType,
            item.entry.subjectKind,
            item.entry.subjectId,
          );
          return key.startsWith("music:") ? [] : [key];
        });
        for (const key of new Set(screenKeys)) {
          await enrichScreenSubject(key, { actor: "library-adopt", composition: libraryMetadata });
        }
      },
    };
  const libraryScan =
    options.libraryScan ??
    defaultLibraryScanDeps(
      // A getter, not a snapshot: rung 4 resolves the live MusicBrainz provider,
      // so a contact saved after startup is used without rebuilding the app.
      () => metadataDeps.providers?.get(MUSICBRAINZ_PROVIDER_ID),
      {
        onFinished: async (scan, request) => {
          await autoImportScan(scan, request, autoImport);
        },
        onImport: async (id) => {
          const scan = getLibraryScan(id);
          if (scan === null) return null;
          return autoImportScan(scan, { autoImport: true }, autoImport, {
            allowPartial: true,
          });
        },
      },
    );
  const libraryOrganise = options.libraryOrganise ?? defaultLibraryOrganiseDeps();
  const libraryTagRepair = options.libraryTagRepair ?? defaultLibraryTagRepairDeps();
  const artworkCache = options.artworkCache ?? defaultArtworkCacheDeps();
  const radio = options.radio ?? defaultRadioDeps();
  // Read the operator's switch, not the code default: a settings key nobody
  // reads is a switch that does nothing. Off unless turned on.
  const authEnabled = (): boolean => effectiveSettings().auth.enabled;
  const tokenStore = new TokenStore();
  const auth = createAuth({
    authority: tokenStore,
    enabled: authEnabled,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  // The routes share the guard's store: minting a token through a different
  // instance would write rows the guard never sees.
  const tokens: TokenDeps = { store: tokenStore, auth, enabled: authEnabled };
  // The stream cannot send a header, so it carries a single-use ticket in the
  // query string instead. The store lives with the guard because the ticket is
  // that guard's credential, in a form a query string can hold.
  const eventsTickets = createEventsTicketStore({
    ttlMs: CONFIG.events.ticketTtlMs.default,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  const uiDir = options.uiDir === undefined ? resolveUiDir() : options.uiDir;
  const logger = options.logger ?? loggerFor("http");

  // The one composition from site rows to answers. Every route and job that
  // searches takes this instance; none builds its own adapter list.
  const siteSearch = new SearchService({ service: providerService, logger });
  const acquisition: AcquisitionDeps = {
    ...(options.acquisition ?? defaultAcquisitionDeps()),
    siteSearch: options.acquisition?.siteSearch ?? siteSearch,
  };
  const siteDeps: SiteDeps = {
    backend: {
      list: (filter) => providerService.list(filter),
      implementations: (kind) => providerService.implementations(kind),
      indexer: (id) => siteSearch.indexer(id),
    },
  };
  const compatDeps: CompatDeps = defaultCompatDeps({
    auth,
    indexers: () => siteSearch.source().indexers,
    logger,
  });

  // Built once, not per request. `defaultSetupDeps()` only creates closures; the
  // registry behind them is still opened lazily, so a test that overrides the
  // router transport leaves every other setup route on the real state. The
  // provider service is the one this process already uses: the import writes
  // through that registry, not a second connection to the same file.
  const setupDeps: SetupDeps = {
    ...defaultSetupDeps(),
    ...options.setup,
    providers: options.setup?.providers ?? providerService,
    // The roots check names a saved device whose mount is gone, and it reads the
    // same store the storage page answers from — a second reader of those rows
    // would be a second set of facts.
    devices: options.setup?.devices ?? (() => storage.store.list()),
  };

  return (request, response) => {
    // `url.pathname` only: a query string can carry a key, and the access line
    // records that a request happened, not what it asked for.
    let path = "/";
    try {
      path = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      // Keep the default; a malformed target still gets its access line.
    }
    const method = request.method ?? "GET";
    const startedAt = Date.now();

    let recorded = false;
    const access = (): void => {
      if (recorded) return;
      recorded = true;
      logger.info("request served", {
        method,
        path,
        status: response.statusCode,
        ms: Date.now() - startedAt,
      });
    };
    // `finish` is the normal end; `close` covers a client that hung up first,
    // and the flag keeps one request from producing two lines.
    response.once("finish", access);
    response.once("close", access);

    return handle(
    request,
    response,
    policies,
    pluginAdmin,
    pluginHost,
    wanted,
    auth,
    authEnabled,
    eventsTickets,
    downloads,
    jobs,
    acquisition,
    taste,
    library,
    libraryCatalog,
    discover,
    libraryScan,
    libraryAdopt,
    libraryOrganise,
    libraryTagRepair,
    artworkCache,
    radio,
    providers,
    providerService,
    siteSearch,
    siteDeps,
    compatDeps,
    storage,
    tokens,
    logger,
    uiDir,
    metadataDeps,
    subtitleDeps,
    setupDeps,
    securityDeps,
  ).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) {
        // A route may name the verbs in `details.allow` instead of writing the
        // 405 itself; the caller still gets the header the contract promises.
        if (isRecord(error.details) && typeof error.details.allow === "string") {
          response.setHeader("allow", error.details.allow);
        }
        send(response, error.status, {
          error: {
            message: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
          },
        });
        return;
      }
      if (error instanceof TypeError || error instanceof RangeError) {
        send(response, 400, { error: { message: error.message } });
        return;
      }
      options.log?.(
        error instanceof Error ? (error.stack ?? error.message) : String(error),
      );
      send(response, 500, { error: { message: "internal error" } });
    });
  };
}
