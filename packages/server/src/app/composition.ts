/**
 * Builds the process-wide dependencies the HTTP surface serves from.
 *
 * Every store, guard, registry and composition is created once per app here
 * and passed down to the route groups. The order of construction is deliberate:
 * later pieces close over earlier ones, so a test override and a process
 * default share the same instances.
 */

import {
  CONFIG,
  MUSICBRAINZ_PROVIDER_ID,
  ProviderService,
  SearchService,
  TokenStore,
  acceptMetadataCandidate,
  acquisitionEnabled,
  catalogIdentityOf,
  catalogKeyOf,
  catalogKeyOfWanted,
  createPolicies,
  decideMetadataCandidate,
  effectiveSettings,
  getLibraryEntry,
  getLibraryScan,
  insertMetadataCandidates,
  isMediaPath,
  libraryStats,
  listLibraryEntries,
  loggerFor,
  metadataSummary,
  pageEpisodeInventory,
  recordMetadataRefreshRun,
  researchMetadataCandidates,
  runLibraryBackfill,
  selectCatalogGroups,
  selectCompatEpisodeMonitors,
  selectMetadataCandidate,
  selectMetadataCandidates,
  selectSubjectMetadata,
  selectSubjectMetadataByKey,
  selectSubjectPolicies,
  selectSubjectPolicy,
  storageStore,
  undoLibraryMetadataWrite,
  writeSubjectPolicy,
  type Logger,
  type Policies,
  type SiteSearch,
} from "@freebootarr/core";
import { createAuth, type AuthGuard } from "../auth.js";
import { defaultAcquisitionDeps, type AcquisitionDeps } from "../acquisition.js";
import { defaultArtworkCacheDeps, type ArtworkCacheDeps } from "../artwork-cache.js";
import { defaultCompatDeps, type CompatDeps } from "../compat.js";
import { defaultDownloadsDeps, type DownloadsDeps } from "../downloads.js";
import { discoverDepsFor, type DiscoverDeps } from "../discover.js";
import { createEventsTicketStore, type EventsTicketStore } from "../events/ticket.js";
import { defaultJobsDeps, type JobsDeps } from "../jobs.js";
import { autoImportScan } from "../library-auto-import.js";
import { defaultLibraryAdoptDeps, type LibraryAdoptDeps } from "../library-adopt.js";
import { defaultLibraryOrganiseDeps, type LibraryOrganiseDeps } from "../library-organise.js";
import { defaultLibraryScanDeps, type LibraryScanDeps } from "../library-scan.js";
import { defaultLibraryTagRepairDeps, type LibraryTagRepairDeps } from "../library-tag-repair.js";
import type { LibraryCatalogDeps } from "../library-catalog.js";
import type { LibraryDeps } from "../library.js";
import { createLibraryMetadataComposition } from "../library-metadata.js";
import { defaultMetadataDeps, type MetadataDeps } from "../metadata.js";
import { PluginAdmin } from "../plugin-admin.js";
import { defaultPluginHostDeps, type PluginHostDeps } from "../plugin-host.js";
import type { ProviderDeps } from "../providers.js";
import { defaultRadioDeps, type RadioDeps } from "../radio.js";
import { enrichScreenSubject, writeScreenSubjects } from "../screen-metadata.js";
import { defaultSecurityDeps, type SecurityDeps } from "../security.js";
import { defaultSetupDeps, type SetupDeps } from "../setup.js";
import type { SiteDeps } from "../sites.js";
import { resolveUiDir } from "../static.js";
import type { StorageDeps } from "../storage.js";
import { defaultSubtitleDeps, type SubtitleDeps } from "../subtitles.js";
import { defaultTasteDeps, type TasteDeps } from "../taste.js";
import type { TokenDeps } from "../tokens.js";
import { defaultWantedDeps, type WantedDeps } from "../wanted.js";
import type { AppOptions } from "./options.js";

export interface AppDeps {
  policies: Policies;
  pluginAdmin: PluginAdmin;
  pluginHost: PluginHostDeps;
  wanted: WantedDeps;
  auth: AuthGuard;
  authEnabled: () => boolean;
  eventsTickets: EventsTicketStore;
  downloads: DownloadsDeps;
  jobs: JobsDeps;
  acquisition: AcquisitionDeps;
  taste: TasteDeps;
  library: LibraryDeps;
  libraryCatalog: LibraryCatalogDeps;
  discover: DiscoverDeps;
  libraryScan: LibraryScanDeps;
  libraryAdopt: LibraryAdoptDeps;
  libraryOrganise: LibraryOrganiseDeps;
  libraryTagRepair: LibraryTagRepairDeps;
  artworkCache: ArtworkCacheDeps;
  radio: RadioDeps;
  providers: ProviderDeps;
  providerService: ProviderService;
  siteSearch: SiteSearch;
  siteDeps: SiteDeps;
  compatDeps: CompatDeps;
  storage: StorageDeps;
  tokens: TokenDeps;
  logger: Logger;
  uiDir: string | null;
  metadataDeps: MetadataDeps;
  subtitleDeps: SubtitleDeps;
  setupDeps: SetupDeps;
  securityDeps: SecurityDeps;
}

function isMusicCatalogKey(catalogKey: string): boolean {
  try {
    return catalogIdentityOf(catalogKey).mediaType === "music";
  } catch {
    // Keys come from catalogKeyOf; a malformed one keeps the older prefix test.
    return catalogKey.startsWith("music:");
  }
}

export function composeApp(options: AppOptions): AppDeps {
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
                    : "Optional. Set a Fanart.tv API key under Settings → Connections → Metadata to add banners, clearart, disc art and landscapes.",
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
        composition: libraryMetadata,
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
          return isMusicCatalogKey(key) ? [] : [key];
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

  return {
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
  };
}
