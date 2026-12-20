/**
 * The Sonarr/Radarr v3 compatibility surface.
 *
 * A router module, not part of `app.ts`: `handleCompat` returns true when it
 * handled the request and false otherwise, so the parent mounts it with one
 * line. It exists because Seerr and Bazarr reach the *arr apps over HTTP, so
 * speaking their route language is the cheapest migration path — the shapes and
 * the reasoning are in `@freebootarr/core`'s `compat` module, and this file only
 * turns requests into calls on them.
 *
 * ## What is answered, and what is not
 *
 * `COMPAT_SUPPORTED_ROUTES` and `COMPAT_UNSUPPORTED_ROUTES` are the matrix, and
 * they live in `core` beside the projections so a route cannot exist here
 * without being listed there. An unknown `/api/v3/...` path falls through to the
 * parent's 404 rather than answering an empty resource: an empty list and a
 * refused route must not look the same to a client.
 *
 * Controller names are folded once, in `COMPAT_CONTROLLERS`: a client spells
 * `/qualityProfile` and `/rootfolder` the way the reference app's C# types are
 * spelled, and a case-sensitive literal comparison made Seerr's first data call
 * a 404. A new controller goes into that list and a lowercase literal, never
 * beside an existing route under a second casing.
 *
 * The two collection routes a failed call is fatal in are always lists:
 * `/tag` answers `[]` and `/rootfolder` answers the configured
 * `import.library_root` or `[]`. Seerr and Bazarr both abort a whole scan when
 * a list call returns the error envelope.
 *
 * ## Version
 *
 * `system/status` reports `COMPAT_REPORTED_VERSION` (4.x, not core's 3.x route
 * family): a `major <= 3` makes Seerr ask for `/languageprofile` before it will
 * save a server, and that route is deliberately absent. `/api/system/status`
 * is answered with the same document because Bazarr probes it before switching
 * on the version.
 *
 * ## Authentication
 *
 * The same guard the rest of the API uses (`./auth.ts`), which accepts
 * `X-Api-Key`, `Authorization: Bearer` and `?apikey=`; Seerr and Bazarr send the
 * query form, and a surface that read only the header would fail against both.
 * The guard is created once by the composition, not per request, because its
 * constructor writes the one startup line that says whether auth is on.
 *
 * A parent that has already guarded `/api/*` may pass its own guard and the
 * request is then verified twice. That is harmless — `TokenStore.verify` is one
 * indexed read and its `last_used_at` write is coalesced — and it keeps this
 * module mountable on its own.
 *
 * ## What this module never does
 *
 * It never reads a secret into a response: `X-Api-Key` is passed to the guard
 * and never logged, `?apikey=` is never echoed, and a release resource carries
 * no download URL because a Torznab link contains the indexer's apikey. It also
 * never mutates the queue or the library: the only write path is `POST
 * /command`, and a command either runs a discovery over the wanted engine or is
 * recorded as `aborted` with the reason.
 */

import fs from "node:fs";
import os from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  EVENT_TYPE,
  appendEvent,
  createPolicies,
  decisionStats,
  effectiveSettings,
  getLibraryEntry,
  listLibraryEntries,
  loggerFor,
  mediaIndexerCategories,
  parseTvSubjectId,
  queryDecisions,
  searchTiers,
  selectCompatTitleById,
  systemInfo,
  toHealth,
  toHistory,
  toQualityProfile,
  toQueue,
  toRelease,
  toSystemStatus,
  TokenStore,
  libraryStats,
  writeCompatEpisodeMonitors,
  COMPAT_API_ROOT,
  COMPAT_REPORTED_VERSION,
  COMPAT_SUPPORTED_ROUTES,
  COMPAT_UNSUPPORTED_ROUTES,
  type CompatCommandStatus,
  type CompatSystemInput,
  type Decision,
  type Indexer,
  type Logger,
  type MediaType,
  type Policies,
  type RootFolderResource,
  type WantedItem,
  type WantedItemInput,
} from "@freebootarr/core";
import { createAuth, type AuthGuard } from "./auth.js";
import {
  handleCommand,
  MemoryCommandLog,
  releaseSearch,
  wantedRunner,
  type CommandLog,
  type CompatCommandLookup,
  type CompatCommandRunner,
} from "./compat-commands.js";
import {
  allMovieResources,
  allSeriesEntries,
  builtEpisodes,
  COMPAT_ACTOR,
  createCompatMovie,
  createCompatSeries,
  episodeListFor,
  isoNow,
  movieResourceMatches,
  seriesEntryMatches,
} from "./compat-identity.js";
import { rootFoldersFromSettings } from "./compat-projection.js";
import { defaultDownloadsDeps, reportedQueue, type DownloadsDeps } from "./downloads.js";
import {
  HttpError,
  integerParam,
  objectBody,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import type { LibraryDeps } from "./library.js";
import { defaultWantedDeps, type WantedDeps } from "./wanted.js";

export {
  COMPAT_SERVER_COMMANDS,
  commandPlan,
  MemoryCommandLog,
} from "./compat-commands.js";
export type {
  CommandLog,
  CompatCommandOutcome,
  CompatCommandPlan,
  CompatCommandRunner,
  CompatServerCommandName,
  CompatV3CommandName,
} from "./compat-commands.js";

/** v3's own default page size, so a client that omits `pageSize` pages as it expects. */
const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 1000;

/**
 * The version this surface reports, which is not core's `COMPAT_VERSION`.
 *
 * Clients branch on the major number before the first data call: Seerr's Sonarr
 * settings test asks for `/languageprofile` while the reported major is 3 or
 * less, and fails the whole Test when that route 404s (seerr-team/seerr#602,
 * sct/overseerr#3013). Bazarr takes the 3.x branch only when the string starts
 * with `3.` and skips language profiles otherwise. The route family this
 * surface implements is still v3 (`/api/v3`); Sonarr v4 itself serves that same
 * family and reports a 4.x version on it, so `4.0.0` is both true and what
 * keeps the language-profile branch out of the handshake.
 *
 * This constant is the server's because `packages/core/src/compat/` is another
 * writer's file in this wave; the coordinator should move it beside
 * `COMPAT_VERSION` so the matrix and the reported number have one home.
 */

/** The history page a client asks for, with the count it needs to page. */
export interface CompatHistorySource {
  page(options: { limit: number; offset: number }): {
    readonly decisions: readonly Decision[];
    readonly total: number;
  };
}

/** Records acceptances and refusals; the default appends to the event stream. */
export interface CompatAudit {
  command(command: string, status: CompatCommandStatus, message: string | null): void;
  refusedCommand(command: unknown): void;
  /** A command whose parameters name a target this record does not hold. */
  refusedTarget(command: string, target: string): void;
}

/**
 * Everything `handleCompat` needs. The five-argument form the composition calls
 * uses `defaultCompatDeps()`; a test passes its own and touches no database.
 */
export interface CompatDeps {
  readonly auth: AuthGuard;
  readonly library: LibraryDeps;
  readonly downloads: Pick<DownloadsDeps, "store">;
  readonly policies: Policies;
  /** The indexers a release search may ask. A thunk keeps the registry per-request. */
  readonly indexers: readonly Indexer[] | (() => readonly Indexer[]);
  readonly history: CompatHistorySource;
  readonly run: CompatCommandRunner;
  readonly commands: CommandLog;
  readonly audit: CompatAudit;
  readonly system: () => CompatSystemInput;
  /**
   * The root folders a v3 client may place a title in. The default reads
   * `import.library_root` on every call, so a settings change is visible
   * without a restart; a test passes its own list.
   */
  readonly roots: () => readonly RootFolderResource[];
  /** The wanted list and writer; optional so an injected test can omit it. */
  readonly wanted?: {
    readonly list: () => readonly WantedItem[];
    readonly add?: (input: WantedItemInput, actor: string) => unknown;
  };
  readonly now: () => number;
  readonly logger: Logger;
}

export interface CompatDepsOptions {
  readonly logger?: Logger;
  /** Defaults to the guard the process builds from `auth.enabled` and the token store. */
  readonly auth?: AuthGuard;
  /** Defaults to the wanted engine's own composition, so a run is visible at `/api/wanted`. */
  readonly wanted?: WantedDeps;
  /** The sites a release search may ask; absent means no release search. */
  readonly indexers?: readonly Indexer[] | (() => readonly Indexer[]);
}

function systemInput(): CompatSystemInput {
  const info = systemInfo();
  return {
    schema: info.schema,
    latestSchema: info.latestSchema,
    pending: info.pending,
    stateDir: info.stateDir,
    startupPath: process.cwd(),
    startTime: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    platform: process.platform,
    osName: `${os.type()} ${os.arch()}`,
    osVersion: os.release(),
    runtimeVersion: process.version,
    runtimeName: "node",
    // Core reads it from the connection it already holds; the route layer never
    // queries the database itself.
    sqliteVersion: info.sqliteVersion ?? null,
    // A container is the one environment fact worth reporting and it is cheap to
    // check; a wrong `false` is indistinguishable from a host install, so it is
    // read from the marker the runtime itself leaves.
    docker: fs.existsSync("/.dockerenv"),
    debug: process.env.NODE_ENV !== "production",
    branch: null,
    instanceName: null,
    authentication: effectiveSettings().auth.enabled,
  };
}

/**
 * The status document, with the reported version pinned here rather than in the
 * injected environment facts: a caller that supplies its own `system()` port
 * cannot accidentally make Seerr ask for language profiles.
 */
function statusOf(deps: CompatDeps): ReturnType<typeof toSystemStatus> {
  return toSystemStatus({ ...deps.system(), version: COMPAT_REPORTED_VERSION });
}

/**
 * The composition's wiring.
 *
 * Lazy and memoised: constructing the token store or the wanted registry at
 * import time would open a database while a test that never uses this function
 * is running.
 */
function buildCompatDeps(options: CompatDepsOptions): CompatDeps {
  const wanted = options.wanted ?? defaultWantedDeps();
  const logger = options.logger ?? loggerFor("compat");
  const auth =
    options.auth ??
    createAuth({
      authority: new TokenStore(),
      enabled: effectiveSettings().auth.enabled,
      ...(options.logger === undefined ? {} : { logger: options.logger }),
    });

  const library: LibraryDeps = {
    list: listLibraryEntries,
    get: getLibraryEntry,
    stats: libraryStats,
  };
  const lookup: CompatCommandLookup = {
    movieSubjectId(id) {
      const entry = library.get(id);
      if (entry !== null && entry.mediaType === "movie") return entry.subjectId;
      const compatTitle = selectCompatTitleById(id);
      return compatTitle?.mediaType === "movie" ? compatTitle.subjectId : null;
    },
    seriesKey(id) {
      const entry = library.get(id);
      if (entry !== null && entry.mediaType === "tv") {
        return parseTvSubjectId(entry.subjectId)?.seriesKey ?? entry.subjectId;
      }
      const compatTitle = selectCompatTitleById(id);
      return compatTitle?.mediaType === "tv" ? compatTitle.subjectId : null;
    },
  };
  return {
    auth,
    library,
    downloads: defaultDownloadsDeps(),
    policies: createPolicies(),
    indexers: options.indexers ?? [],
    history: {
      page({ limit, offset }) {
        return { decisions: queryDecisions({ limit, offset }), total: decisionStats().total };
      },
    },
    run: wantedRunner(wanted, lookup),
    wanted: {
      list: () => wanted.store.list(),
      add: (input, actor) => wanted.store.add(input, actor),
    },
    commands: new MemoryCommandLog(),
    audit: {
      command(command, status, message) {
        appendEvent({
          type: EVENT_TYPE.compatCommand,
          actor: COMPAT_ACTOR,
          payload: { command, status, message },
        });
      },
      refusedCommand(command) {
        // The presented name is recorded because a client that posts a wrong one
        // is the finding; it is a command name, never a key.
        appendEvent({
          type: EVENT_TYPE.compatCommandRefused,
          actor: COMPAT_ACTOR,
          payload: { command: typeof command === "string" ? command.slice(0, 100) : null },
        });
      },
      refusedTarget(command, target) {
        // A target the client named and this record does not hold is a rejection
        // worth tuning against; it is an id, never a key.
        appendEvent({
          type: EVENT_TYPE.compatCommandTargetRefused,
          actor: COMPAT_ACTOR,
          payload: { command, target },
        });
      },
    },
    system: () => systemInput(),
    roots: () => rootFoldersFromSettings(effectiveSettings().import.library_root),
    now: () => Date.now(),
    logger,
  };
}

/**
 * The module-level instance, because `handleCompat`'s default argument is
 * evaluated per call: building a token store and a guard on every request would
 * repeat the one startup line per request and re-read settings for a decision
 * that cannot change without a restart. Explicit options always build fresh, so
 * a test can never pick up the process-wide instance by accident.
 */
let sharedDeps: CompatDeps | null = null;

export function defaultCompatDeps(options: CompatDepsOptions = {}): CompatDeps {
  if (
    options.auth !== undefined ||
    options.logger !== undefined ||
    options.wanted !== undefined ||
    options.indexers !== undefined
  ) {
    return buildCompatDeps(options);
  }
  sharedDeps ??= buildCompatDeps({});
  return sharedDeps;
}

function raterOf(policy: Policies["tv"] | Policies["movie"] | Policies["music"]) {
  const active = policy.activeRater();
  return active === null ? null : { id: active.id, version: active.version };
}

function positivePageParam(url: URL, name: string, fallback: number, max?: number): number {
  const value = integerParam(url, name);
  if (value === undefined) return fallback;
  if (value < 1) throw new HttpError(400, `${name} must be a positive integer`);
  return max === undefined ? value : Math.min(value, max);
}

function idParam(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new HttpError(400, "id must be a positive integer");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new HttpError(400, "id must be a positive integer");
  }
  return value;
}

function pageOf<TRecord>(
  records: readonly TRecord[],
  url: URL,
): { page: number; pageSize: number; totalRecords: number; slice: readonly TRecord[] } {
  const page = positivePageParam(url, "page", 1);
  const pageSize = positivePageParam(url, "pageSize", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const offset = (page - 1) * pageSize;
  return {
    page,
    pageSize,
    totalRecords: records.length,
    slice: records.slice(offset, offset + pageSize),
  };
}

/**
 * The controller names this router answers, folded once.
 *
 * A v3 client spells them the way a C# type is spelled — `/qualityProfile`,
 * `/rootfolder`, `/system/status` — and the path is case-sensitive, so a
 * lowercase literal comparison made the first data call of Seerr's Add-Server
 * handshake a 404. Every route below is selected through this list with a
 * lowercase literal, so a new controller cannot be added with a different
 * casing beside an old one; there is one spelling in the comparisons and every
 * request spelling folds into it.
 */
const COMPAT_CONTROLLERS = Object.freeze([
  "system",
  "health",
  "qualityprofile",
  "rootfolder",
  "tag",
  "languageprofile",
  "series",
  "movie",
  "episode",
  "command",
  "queue",
  "history",
  "release",
] as const);

type CompatController = (typeof COMPAT_CONTROLLERS)[number];

function compatController(segment: string | undefined): CompatController | null {
  // An empty path below `/api/v3` has no controller; `null` is the same answer a
  // segment this surface does not know gets.
  if (segment === undefined) return null;
  const folded = segment.toLowerCase();
  return (COMPAT_CONTROLLERS as readonly string[]).includes(folded)
    ? (folded as CompatController)
    : null;
}

/** Bazarr's probe asks the unversioned path before the version switch. */
const COMPAT_UNVERSIONED_STATUS = "/api/system/status";

/**
 * The router. Returns true when the path was this module's, whatever the answer.
 *
 * `deps` is optional so the composition calls the five-argument form; a test
 * passes its own and never opens a database.
 */
export async function handleCompat(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: CompatDeps = defaultCompatDeps(),
): Promise<boolean> {
  const unversionedStatus = path === COMPAT_UNVERSIONED_STATUS;
  if (!unversionedStatus && path !== COMPAT_API_ROOT && !path.startsWith(`${COMPAT_API_ROOT}/`)) {
    return false;
  }

  // The same guard the rest of the API uses, so the accepted key locations and
  // the refusal body cannot drift between the two surfaces.
  if (!deps.auth.guard(request, response, url)) return true;

  if (unversionedStatus) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, statusOf(deps));
    return true;
  }

  const rest = path.slice(COMPAT_API_ROOT.length).replace(/^\/+|\/+$/g, "");
  const segments = rest.length === 0 ? [] : rest.split("/");

  if (segments.length === 0) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      supported: COMPAT_SUPPORTED_ROUTES.length,
      unsupported: COMPAT_UNSUPPORTED_ROUTES,
    });
    return true;
  }

  const [resource, id] = segments;
  const controller = compatController(resource);
  // Not a controller this surface knows: the parent's 404, never an invented
  // empty resource. A known controller can still refuse below, with a reason.
  if (controller === null) return false;

  if (controller === "system" && id?.toLowerCase() === "status" && segments.length === 2) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, statusOf(deps));
    return true;
  }

  if (controller === "health" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, toHealth(deps.system()));
    return true;
  }

  if (controller === "qualityprofile" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, [
      toQualityProfile("tv", raterOf(deps.policies.tv)),
      toQualityProfile("movie", raterOf(deps.policies.movie)),
      toQualityProfile("music", raterOf(deps.policies.music)),
    ]);
    return true;
  }

  if (controller === "rootfolder" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    // `import.library_root` is the target boundary the importer enforces, so it
    // is the only folder a v3 client could place a title in. Unset answers `[]`
    // with a 200; an error object here fails Seerr's Add-Server form even after
    // a successful Test.
    send(response, 200, deps.roots());
    return true;
  }

  if (controller === "tag" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    // Empty is the truth: there is no v3 tag object behind this route. The
    // important part is that a collection route never answers the error
    // envelope — both Seerr and Bazarr abort a whole scan when a list call
    // fails.
    send(response, 200, []);
    return true;
  }

  if (controller === "languageprofile") {
    // Deliberately absent: we do not model profile languages, and a fabricated
    // list makes Seerr require a selection it cannot use. The reported 4.x
    // version keeps this branch out of the handshake.
    return false;
  }

  if (controller === "episode") {
    if (segments.length === 1) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const episodes = episodeListFor(url, deps).map((entry) => ({
        id: entry.id,
        seriesId: entry.seriesId,
        tvdbId: entry.tvdbId,
        seasonNumber: entry.seasonNumber,
        episodeNumber: entry.episodeNumber,
        absoluteEpisodeNumber: entry.absoluteEpisodeNumber,
        title: entry.title,
        airDate: entry.airDate,
        hasFile: entry.hasFile,
        monitored: entry.monitored,
        episodeFileId: entry.episodeFileId,
        unverifiedSceneNumbering: entry.unverifiedSceneNumbering,
        sceneSeasonNumber: entry.sceneSeasonNumber,
        sceneAbsoluteEpisodeNumber: entry.sceneAbsoluteEpisodeNumber,
      }));
      send(response, 200, episodes);
      return true;
    }
    if (segments.length === 2 && id === "monitor") {
      if (!requireMethod(request, response, ["PUT"])) return true;
      const body = objectBody(await readJson(request));
      if (!Array.isArray(body.episodeIds) || body.episodeIds.length === 0) {
        throw new HttpError(400, "episodeIds must be a non-empty array of positive integers");
      }
      const ids: number[] = [];
      for (const raw of body.episodeIds) {
        if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
          throw new HttpError(400, "episodeIds must be positive integers");
        }
        ids.push(raw);
      }
      if (typeof body.monitored !== "boolean") {
        throw new HttpError(400, "monitored must be a boolean");
      }
      const now = builtEpisodes(deps);
      const byId = new Map(now.map((entry) => [entry.id, entry] as const));
      const updates = new Map<string, { episodeKey: string; monitored: boolean }[]>();
      for (const id of ids) {
        const found = byId.get(id);
        if (found === undefined) throw new HttpError(404, `episode ${id} not found`);
        const list = updates.get(found.seriesKey) ?? [];
        list.push({ episodeKey: found.episodeKey, monitored: body.monitored });
        updates.set(found.seriesKey, list);
      }
      const at = isoNow(deps);
      for (const [seriesKey, entries] of updates) {
        writeCompatEpisodeMonitors(seriesKey, entries, at);
      }
      const refreshed = builtEpisodes(deps);
      const wanted = new Set(ids);
      send(
        response,
        200,
        refreshed
          .filter((entry) => wanted.has(entry.id))
          .map((entry) => ({
            id: entry.id,
            seriesId: entry.seriesId,
            tvdbId: entry.tvdbId,
            seasonNumber: entry.seasonNumber,
            episodeNumber: entry.episodeNumber,
            absoluteEpisodeNumber: entry.absoluteEpisodeNumber,
            title: entry.title,
            airDate: entry.airDate,
            hasFile: entry.hasFile,
            monitored: entry.monitored,
            episodeFileId: entry.episodeFileId,
            unverifiedSceneNumbering: entry.unverifiedSceneNumbering,
            sceneSeasonNumber: entry.sceneSeasonNumber,
            sceneAbsoluteEpisodeNumber: entry.sceneAbsoluteEpisodeNumber,
          })),
      );
      return true;
    }
    if (segments.length === 2) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const target = idParam(id);
      const found = builtEpisodes(deps).find((entry) => entry.id === target);
      if (found === undefined) throw new HttpError(404, "episode not found");
      const { seriesKey: _seriesKey, episodeKey: _episodeKey, ...resource } = found;
      send(response, 200, resource);
      return true;
    }
    return false;
  }

  if (controller === "series" || controller === "movie") {
    const mediaType: MediaType = controller === "series" ? "tv" : "movie";
    if (segments.length === 1) {
      if (method === "POST") {
        if (controller === "series") await createCompatSeries(request, response, deps);
        else await createCompatMovie(request, response, deps);
        return true;
      }
      if (!requireMethod(request, response, ["GET"])) return true;
      const resources =
        mediaType === "tv"
          ? allSeriesEntries(deps)
              .filter((entry) => seriesEntryMatches(entry, url))
              .map((entry) => entry.resource)
          : allMovieResources(deps).filter((resource) => movieResourceMatches(resource, url));
      // A filter miss is `[]`, never the whole library: Seerr's scanner reads a
      // 200 with no match as proof that the title is absent, and answering the
      // library instead would make every match look present.
      send(response, 200, resources);
      return true;
    }
    if (segments.length === 2) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const target = idParam(id);
      const seriesEntry =
        mediaType === "tv"
          ? allSeriesEntries(deps).find(
              (entry) => entry.resource.id === target || entry.memberIds.includes(target),
            )
          : undefined;
      const resource =
        mediaType === "tv"
          ? seriesEntry?.resource
          : allMovieResources(deps).find((candidate) => candidate.id === target);
      if (resource === undefined) {
        throw new HttpError(404, `${controller} not found`);
      }
      send(response, 200, resource);
      return true;
    }
    return false;
  }

  if (controller === "queue" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    // The queue read is the store's reported set, not its ledger: active,
    // failed and vanished rows, without the finished history.
    const grabs = await reportedQueue(deps.downloads.store);
    const paged = pageOf(grabs, url);
    send(response, 200, {
      page: paged.page,
      pageSize: paged.pageSize,
      // Sorting is fixed newest-first; echoing a requested key would claim we
      // applied it.
      sortKey: null,
      sortDirection: null,
      totalRecords: paged.totalRecords,
      records: paged.slice.map((grab) => toQueue(grab)),
    });
    return true;
  }

  if (controller === "history" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const page = positivePageParam(url, "page", 1);
    const pageSize = positivePageParam(url, "pageSize", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const offset = (page - 1) * pageSize;
    const { decisions, total } = deps.history.page({ limit: pageSize, offset });
    send(response, 200, {
      page,
      pageSize,
      sortKey: null,
      sortDirection: null,
      totalRecords: total,
      records: decisions.map(toHistory),
    });
    return true;
  }

  if (controller === "release" && segments.length === 1) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const { mediaType, id } = releaseSearch(url);
    const entry = deps.library.get(id);
    if (entry === null || entry.mediaType !== mediaType) {
      throw new HttpError(404, `no ${mediaType} with id ${id}`);
    }
    const limit = integerParam(url, "limit");
    const settings = effectiveSettings();
    const categories = mediaIndexerCategories(mediaType, settings);
    const common = {
      ...(limit === undefined ? {} : { limit }),
      ...(categories.length === 0 ? {} : { categories: [...categories] }),
    };
    const indexers = typeof deps.indexers === "function" ? deps.indexers() : deps.indexers;
    const result = await searchTiers(
      indexers,
      mediaType === "tv"
        ? { kind: "tv", query: entry.subjectName, ...common }
        : { kind: "movie", query: entry.subjectName, ...common },
      { settings },
    );
    send(
      response,
      200,
      result.candidates.map((candidate) =>
        toRelease(
          candidate,
          mediaType === "tv" ? { seriesId: id } : { movieId: id },
        ),
      ),
    );
    return true;
  }

  if (controller === "command") {
    if (segments.length === 1) {
      await handleCommand(request, response, method, deps);
      return true;
    }
    if (segments.length === 2) {
      if (!requireMethod(request, response, ["GET"])) return true;
      const record = deps.commands.get(idParam(id));
      if (record === null) throw new HttpError(404, "command not found");
      send(response, 200, record);
      return true;
    }
    return false;
  }

  // A `/api/v3/...` path this surface does not answer: the parent's 404, with
  // the matrix one call away at `/api/v3`.
  return false;
}
