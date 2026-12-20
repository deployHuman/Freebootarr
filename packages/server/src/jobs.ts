/**
 * Job routes.
 *
 * A router module, not part of `app.ts`: `handleJobs` returns true when it
 * handled the request and false otherwise, so the parent mounts it with one
 * line. `app.ts` must also start the scheduler at boot (or the Start control
 * has to be pressed after every restart), and the shutdown path should call
 * `shutdown()`.
 *
 * The scheduler is process-wide. `defaultJobsDeps()` memoises one instance on
 * first use, so a request cannot create a second scheduler with a second set of
 * timers over the same run file. Tests pass their own deps.
 *
 * `createJobDefinitions` is the composition point for the shipped jobs: it
 * wires `music-discovery` to the Taste-aware discovery pipeline,
 * `wanted-acquire` to the indexer search and acquisition manager,
 * `download-poll` to the acquisition manager, `import-poll` to the import
 * composition and `media-playlists` to the media-server playlist sync. A sent
 * grab is reconciled and observed, and a finished one is planned, placed,
 * recorded and committed without a request. `cleanup` prunes expired recovery
 * copies through the same core service the Recovery routes use, and
 * `events-retention` applies `events.retention_days` weekly through the same
 * prune the Event log settings pane previews. The movie/TV RSS promotion pass
 * was removed: tracker recent feeds are syntax-only candidates with no
 * metadata or ownership check. TV wanted items come from a person's Want
 * action and from `series-tracking`, which refreshes the series policies and
 * adds season packs for new or missing whole seasons.
 *
 * `POST /api/jobs/:id/run` waits for the attempt and returns the run it wrote.
 * That is right for the shipped jobs, whose handlers are short; a handler that
 * outlives a proxy timeout should be designed to return its own id rather than
 * change this route's contract.
 *
 * The job handlers live under `./jobs/`, one module per handler group: each
 * owns its factory, options, summary shape and the private helpers only it
 * uses. This module is the composition and route surface: it wires the shipped
 * definitions, owns the process-wide scheduler, serves the routes, and
 * re-exports every handler factory and summary type by name so callers keep
 * importing from `jobs.js`.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  JOB_RUN_STATUSES,
  JobRunStore,
  JobScheduler,
  defaultJobDefinitions,
  isJobRunStatus,
  type DefaultJobHandlers,
  type JobConfiguration,
  type JobDefinition,
  type JobEventSink,
  type JobRunStoreOptions,
  type Logger,
  type SchedulerClearTimer,
  type SchedulerClock,
  type SchedulerSetTimer,
} from "@freebootarr/core";
import { jobConfigurationFrom } from "./job-settings.js";
import { createMediaPlaylistsHandler } from "./media-playlists.js";
import { defaultAcquisitionDeps, type AcquisitionDeps } from "./acquisition.js";
import {
  METADATA_REFRESH_JOB_ID,
  createMetadataRefreshHandler,
} from "./metadata-refresh-job.js";
import {
  HttpError,
  integerParam,
  queryValue,
  requireMethod,
  send,
} from "./http.js";
import {
  createDownloadPollHandler,
  type DownloadPollOutcome,
  type DownloadPollSummary,
  type GrabObservationView,
  type IntentOutcomeView,
} from "./jobs/download-poll.js";
import {
  createImportPollHandler,
  type ImportPollFailureView,
  type ImportPollHeldSweepView,
  type ImportPollPlanView,
  type ImportPollSummary,
} from "./jobs/import-poll.js";
import {
  createWantedAcquireHandler,
  type WantedAcquireHandlerOptions,
} from "./jobs/wanted-acquire.js";
import {
  createMusicEnrichHandler,
  type MusicEnrichHandlerOptions,
  type MusicEnrichItemSummary,
  type MusicEnrichSummary,
} from "./jobs/music-enrich.js";
import {
  createMusicDiscoveryHandler,
  type MusicDiscoveryHandlerOptions,
  type MusicDiscoverySummary,
} from "./jobs/music-discovery.js";
import {
  createEventRetentionHandler,
  createRecoveryCleanupHandler,
  type EventRetentionSummary,
  type RecoveryCleanupSummary,
} from "./jobs/maintenance.js";
import { createSubtitlesFetchHandler, type SubtitleFetchJobSummary } from "./jobs/subtitles-fetch.js";
import {
  createSeriesTrackingHandler,
  type SeriesTrackingHandlerOptions,
  type SeriesTrackingPolicySummary,
  type SeriesTrackingSeasonSummary,
  type SeriesTrackingSummary,
} from "./jobs/series-tracking.js";

export {
  createDownloadPollHandler,
  createEventRetentionHandler,
  createImportPollHandler,
  createMusicDiscoveryHandler,
  createMusicEnrichHandler,
  createRecoveryCleanupHandler,
  createSeriesTrackingHandler,
  createSubtitlesFetchHandler,
  createWantedAcquireHandler,
  type DownloadPollOutcome,
  type DownloadPollSummary,
  type EventRetentionSummary,
  type GrabObservationView,
  type ImportPollFailureView,
  type ImportPollHeldSweepView,
  type ImportPollPlanView,
  type ImportPollSummary,
  type IntentOutcomeView,
  type MusicDiscoveryHandlerOptions,
  type MusicDiscoverySummary,
  type MusicEnrichHandlerOptions,
  type MusicEnrichItemSummary,
  type MusicEnrichSummary,
  type RecoveryCleanupSummary,
  type SeriesTrackingHandlerOptions,
  type SeriesTrackingPolicySummary,
  type SeriesTrackingSeasonSummary,
  type SeriesTrackingSummary,
  type SubtitleFetchJobSummary,
  type WantedAcquireHandlerOptions,
};

export interface CreateSchedulerOptions extends JobRunStoreOptions {
  readonly jobs?: readonly JobDefinition[];
  readonly store?: JobRunStore;
  readonly clock?: SchedulerClock;
  readonly setTimer?: SchedulerSetTimer;
  readonly clearTimer?: SchedulerClearTimer;
  readonly emit?: JobEventSink;
  readonly logger?: Logger;
  readonly defaultTimeoutMs?: number;
}

export interface JobsDeps {
  readonly scheduler: JobScheduler;
  readonly store: JobRunStore;
}

/**
 * The shipped jobs with `music-discovery`, `wanted-acquire`, `music-enrich`,
 * `media-playlists`, `download-poll`, `import-poll`, `cleanup` and
 * `events-retention` wired to their compositions. A caller may replace any
 * slot, so a test never needs the process-wide registry.
 */
export function createJobDefinitions(
  deps: AcquisitionDeps,
  handlers: DefaultJobHandlers = {},
  configuration: readonly JobConfiguration[] = [],
): JobDefinition[] {
  return defaultJobDefinitions({
    handlers: {
      ...handlers,
      "music-discovery":
        handlers["music-discovery"] ??
        createMusicDiscoveryHandler(deps.logger === undefined ? {} : { logger: deps.logger }),
      "wanted-acquire":
        handlers["wanted-acquire"] ??
        createWantedAcquireHandler({
          acquisition: deps,
          ...(deps.logger === undefined ? {} : { logger: deps.logger }),
        }),
      "music-enrich":
        handlers["music-enrich"] ??
        createMusicEnrichHandler({
          ...(deps.logger === undefined ? {} : { logger: deps.logger }),
        }),
      "media-playlists":
        handlers["media-playlists"] ??
        createMediaPlaylistsHandler({
          ...(deps.logger === undefined ? {} : { logger: deps.logger }),
        }),
      "import-poll": handlers["import-poll"] ?? createImportPollHandler(deps),
      "download-poll": handlers["download-poll"] ?? createDownloadPollHandler(deps),
      cleanup: handlers.cleanup ?? createRecoveryCleanupHandler(),
      "events-retention":
        handlers["events-retention"] ?? createEventRetentionHandler(),
      "subtitles-fetch":
        handlers["subtitles-fetch"] ?? createSubtitlesFetchHandler(),
      [METADATA_REFRESH_JOB_ID]:
        handlers[METADATA_REFRESH_JOB_ID] ?? createMetadataRefreshHandler(),
      "series-tracking": handlers["series-tracking"] ?? createSeriesTrackingHandler(),
    },
    configuration,
  });
}

/** Explicit wiring, for a test or a caller that wants its own scheduler. */
export function createJobsDeps(options: CreateSchedulerOptions = {}): JobsDeps {
  const store = options.store ?? new JobRunStore(options);
  const scheduler = new JobScheduler({
    jobs: options.jobs ?? defaultJobDefinitions(),
    store,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.setTimer === undefined ? {} : { setTimer: options.setTimer }),
    ...(options.clearTimer === undefined ? {} : { clearTimer: options.clearTimer }),
    ...(options.emit === undefined ? {} : { emit: options.emit }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: options.defaultTimeoutMs }),
  });
  return { scheduler, store };
}

export function createScheduler(options: CreateSchedulerOptions = {}): JobScheduler {
  return createJobsDeps(options).scheduler;
}

let shared: JobsDeps | null = null;

/**
 * The process-wide dependencies, created on first use so a corrupt run file is
 * a 500 on the route that reads it rather than a crash at import.
 *
 * `server.ts` starts this scheduler, so the poll is wired in the running
 * process without a second edit there: the definitions carry the handler that
 * composes the shared grab store with the provider registry.
 */
export function defaultJobsDeps(): JobsDeps {
  shared ??= createJobsDeps({
    jobs: createJobDefinitions(defaultAcquisitionDeps(), {}, jobConfigurationFrom()),
  });
  return shared;
}

function schedulerView(deps: JobsDeps): Record<string, unknown> {
  return {
    running: deps.scheduler.isRunning(),
    stoppedAt: deps.scheduler.stoppedAt(),
    jobs: deps.scheduler.list(),
  };
}

export async function handleJobs(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: JobsDeps = defaultJobsDeps(),
): Promise<boolean> {
  if (path !== "/api/jobs" && !path.startsWith("/api/jobs/")) return false;

  if (path === "/api/jobs") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, schedulerView(deps));
    return true;
  }

  if (path === "/api/jobs/runs") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const jobId = queryValue(url, "jobId");
    const status = queryValue(url, "status");
    const limit = integerParam(url, "limit");
    const maxLimit = CONFIG.list.maxLimit.default;
    if (limit !== undefined && (limit < 1 || limit > maxLimit)) {
      throw new HttpError(400, `limit must be between 1 and ${maxLimit}`);
    }
    if (status !== undefined && !isJobRunStatus(status)) {
      throw new HttpError(400, `status must be one of ${JOB_RUN_STATUSES.join(", ")}`);
    }
    // The store bounds by job only, so the status filter runs before the slice:
    // filtering a limited page would return fewer than `limit` matches.
    const runs = deps.store.list({ ...(jobId === undefined ? {} : { jobId }) });
    const filtered = status === undefined ? runs : runs.filter((run) => run.status === status);
    send(response, 200, {
      runs: limit === undefined ? filtered : filtered.slice(0, limit),
    });
    return true;
  }

  if (path === "/api/jobs/start" || path === "/api/jobs/stop") {
    if (!requireMethod(request, response, ["POST"])) return true;
    if (path === "/api/jobs/start") await deps.scheduler.start();
    else deps.scheduler.stop();
    send(response, 200, schedulerView(deps));
    return true;
  }

  const runPath = /^\/api\/jobs\/([^/]+)\/run$/.exec(path);
  if (runPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const jobId = decodeURIComponent(runPath[1] ?? "");
    try {
      const run = await deps.scheduler.runNow(jobId);
      send(response, 200, { run });
    } catch (error) {
      if (error instanceof RangeError) throw new HttpError(404, error.message);
      throw error;
    }
    return true;
  }

  return false;
}
