/**
 * The dependency wiring and system facts for the v3 compatibility surface.
 *
 * Lazy and memoised: constructing the token store or the wanted registry at
 * import time would open a database while a test that never uses this function
 * is running.
 */

import fs from "node:fs";
import os from "node:os";
import {
  EVENT_TYPE,
  appendEvent,
  createPolicies,
  decisionStats,
  effectiveSettings,
  getLibraryEntry,
  listLibraryEntries,
  loggerFor,
  libraryStats,
  parseTvSubjectId,
  queryDecisions,
  selectCompatTitleById,
  systemInfo,
  toSystemStatus,
  TokenStore,
  COMPAT_REPORTED_VERSION,
  type CompatCommandStatus,
  type CompatSystemInput,
  type Decision,
  type Indexer,
  type Logger,
  type Policies,
  type RootFolderResource,
  type WantedItem,
  type WantedItemInput,
} from "@freebootarr/core";
import { createAuth, type AuthGuard } from "./auth.js";
import {
  MemoryCommandLog,
  wantedRunner,
  type CommandLog,
  type CompatCommandLookup,
  type CompatCommandRunner,
} from "./compat-commands.js";
import { COMPAT_ACTOR } from "./compat-identity.js";
import { rootFoldersFromSettings } from "./compat-projection.js";
import { defaultDownloadsDeps, type DownloadsDeps } from "./downloads.js";
import type { LibraryDeps } from "./library.js";
import { defaultWantedDeps, type WantedDeps } from "./wanted.js";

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
export function statusOf(deps: CompatDeps): ReturnType<typeof toSystemStatus> {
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
