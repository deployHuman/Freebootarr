/**
 * Pure projections from our record into the v3 shapes.
 *
 * Nothing here reads the database, the clock or the file system: each function
 * takes a value our modules already produce and returns a resource. That is what
 * makes "missing data is explicit" checkable — a projection cannot go and look
 * something up, so a field it cannot fill is visibly `null`, `false` or `[]`.
 *
 * The input types are the real ones (`LibraryEntry`, `Decision`, `GrabRecord`,
 * `SearchCandidate`) rather than copies, so a field we add to a record is
 * considered here instead of leaking into the wire shape by accident.
 */

import { dirname } from "node:path";

import type { Decision } from "../decisions.js";
import type { DownloadState, GrabRecord } from "../downloads/types.js";
import type { MediaType } from "../domain.js";
import type { LibraryEntry } from "../library/types.js";
import type { SearchCandidate } from "../search/types.js";
import { unicodeSlug } from "../text/index.js";
import {
  COMPAT_APP_NAME,
  COMPAT_VERSION,
  historyEventType,
  qualityProfileIdFor,
} from "./capabilities.js";
import { COMPAT_QUEUE_STATE } from "./types.js";
import type {
  CommandResource,
  CompatCommandStatus,
  CompatQueueState,
  HealthResource,
  HistoryResource,
  MovieResource,
  QueueResource,
  QualityProfileResource,
  ReleaseResource,
  SeriesResource,
  SeriesStatisticsResource,
  SystemStatus,
} from "./types.js";

/** The fields a series or movie resource needs from the compat layer itself. */
export interface CompatMediaOptions {
  /** The media policy this resource belongs to; `qualityProfileIdFor(mediaType)`. */
  readonly qualityProfileId?: number;
  /** State directory, used as `appData`; the resource never reads it. */
  readonly rootFolderPath?: string;
  /** The monitored answer from the subject policy or compat row; default false. */
  readonly monitored?: boolean;
}

/**
 * Everything `toSystemStatus` needs, gathered by the caller.
 *
 * Flat and required rather than read from `process` here, so the projection
 * stays pure and a test can describe a Linux container without running on one.
 */
export interface CompatSystemInput {
  readonly schema: number;
  readonly latestSchema: number;
  readonly pending: boolean;
  readonly stateDir: string;
  readonly startupPath: string;
  readonly startTime: string;
  readonly platform: string;
  readonly osName: string;
  readonly osVersion: string;
  readonly runtimeVersion: string;
  readonly runtimeName: string;
  readonly sqliteVersion: string | null;
  readonly docker: boolean;
  readonly debug: boolean;
  readonly branch: string | null;
  readonly instanceName: string | null;
  /** The resolved `auth.enabled` switch. */
  readonly authentication: boolean;
  /** Defaults to `COMPAT_VERSION`; exists so a test can pin it. */
  readonly version?: string;
}

function slugOf(title: string, id: number): string {
  const slug = unicodeSlug(title);
  // The id keeps two rows with one title addressable; a slug alone is not a key.
  return slug.length === 0 ? `title-${id}` : `${slug}-${id}`;
}

function singleFileStatistics(sizeOnDisk: number): SeriesStatisticsResource {
  // One placed file is one episode file as far as this surface can tell: the
  // count is of what we hold, not of what the series contains.
  return {
    seasonCount: 0,
    episodeFileCount: 1,
    episodeCount: 1,
    totalEpisodeCount: 1,
    sizeOnDisk,
    percentOfEpisodes: 100,
  };
}

/**
 * One library row becomes one series resource.
 *
 * Our record is a file, not a series: `subjectName` is the show's name and
 * `subjectId` is the subject the decision named — for TV, the episode key. So a
 * show with four placed episodes appears four times, once per file. That is
 * honest about what we hold; inventing a series table would be a schema change,
 * not a projection. `seasons` is empty because the season number was never
 * recorded.
 *
 * `monitored` is false because a library row is evidence of one placement, not a
 * subscription to look for more. `hasFile` is true because the row exists only
 * when bytes were placed.
 */
export function toSeries(entry: LibraryEntry, options: CompatMediaOptions = {}): SeriesResource {
  if (entry.mediaType !== "tv") {
    throw new TypeError(`toSeries needs a tv library entry, got ${entry.mediaType}`);
  }
  return {
    id: entry.id,
    title: entry.subjectName,
    sortTitle: entry.subjectName.toLowerCase(),
    status: "unknown",
    overview: null,
    network: null,
    images: [],
    seasons: [],
    statistics: singleFileStatistics(entry.sizeBytes),
    year: null,
    path: dirname(entry.path),
    qualityProfileId: options.qualityProfileId ?? qualityProfileIdFor("tv"),
    monitored: options.monitored ?? false,
    seasonFolder: false,
    runtime: null,
    tvdbId: null,
    tvMazeId: null,
    imdbId: null,
    titleSlug: slugOf(entry.subjectName, entry.id),
    rootFolderPath: options.rootFolderPath ?? "",
    genres: [],
    tags: [],
    added: entry.recordedAt,
    hasFile: true,
    sizeOnDisk: entry.sizeBytes,
  };
}

/**
 * One library row becomes one movie resource.
 *
 * The row is created when an import placed a file, so `hasFile` and
 * `isAvailable` are true by construction; `tmdbId` stays null because we never
 * resolved one and an id that points at the wrong film is worse than none.
 */
export function toMovie(entry: LibraryEntry, options: CompatMediaOptions = {}): MovieResource {
  if (entry.mediaType !== "movie") {
    throw new TypeError(`toMovie needs a movie library entry, got ${entry.mediaType}`);
  }
  return {
    id: entry.id,
    title: entry.subjectName,
    originalTitle: entry.subjectName,
    sortTitle: entry.subjectName.toLowerCase(),
    status: "unknown",
    overview: null,
    images: [],
    year: null,
    path: dirname(entry.path),
    qualityProfileId: options.qualityProfileId ?? qualityProfileIdFor("movie"),
    monitored: options.monitored ?? false,
    isAvailable: true,
    hasFile: true,
    sizeOnDisk: entry.sizeBytes,
    tmdbId: null,
    imdbId: null,
    titleSlug: slugOf(entry.subjectName, entry.id),
    rootFolderPath: options.rootFolderPath ?? "",
    genres: [],
    tags: [],
    added: entry.recordedAt,
  };
}

/**
 * How one of our grab states reads as a v3 tracked download.
 *
 * The vocabularies do not line up, and the mapping is a judgement rather than a
 * translation: `stalled` and `paused` have no v3 state, so they report
 * `downloading` with a `warning`, which is exactly what a client uses the status
 * field for. `cleaned` reports `imported` because the manager only cleans a grab
 * whose bytes were taken.
 */
const QUEUE_STATE_MAP = {
  sent: { state: COMPAT_QUEUE_STATE.downloading, status: "ok" },
  queued: { state: COMPAT_QUEUE_STATE.downloading, status: "ok" },
  downloading: { state: COMPAT_QUEUE_STATE.downloading, status: "ok" },
  stalled: { state: COMPAT_QUEUE_STATE.downloading, status: "warning" },
  paused: { state: COMPAT_QUEUE_STATE.downloading, status: "warning" },
  finished: { state: COMPAT_QUEUE_STATE.downloaded, status: "ok" },
  failed: { state: COMPAT_QUEUE_STATE.failed, status: "error" },
  vanished: { state: COMPAT_QUEUE_STATE.failed, status: "error" },
  cleaned: { state: COMPAT_QUEUE_STATE.imported, status: "ok" },
} as const satisfies Readonly<
  Record<DownloadState, { state: CompatQueueState; status: QueueResource["trackedDownloadStatus"] }>
>;

/**
 * One grab becomes one queue record.
 *
 * The grab carries the client's state and its id, and nothing else: no title, no
 * byte counters, no ETA. Those are `null` here rather than estimated, because a
 * queue whose `sizeleft` is a guess is worse than one that says it does not
 * know. `errorMessage` is the manager's own end reason, never a paraphrase.
 */
export function toQueue(grab: GrabRecord, endReason: string | null = grab.endReason): QueueResource {
  const mapped = QUEUE_STATE_MAP[grab.state];
  return {
    id: grab.id,
    seriesId: null,
    episodeId: null,
    seasonNumber: null,
    movieId: null,
    title: null,
    status: mapped.state,
    trackedDownloadStatus: mapped.status,
    trackedDownloadState: mapped.state,
    statusMessages: [],
    size: null,
    sizeleft: null,
    timeleft: null,
    estimatedCompletionTime: null,
    downloadId: grab.clientItemId,
    protocol: null,
    downloadClient: grab.clientId.length === 0 ? null : grab.clientId,
    indexer: null,
    outputPath: null,
    errorMessage: mapped.status === "error" ? endReason : null,
  };
}

/**
 * One decision becomes one history record.
 *
 * A decision is the only per-candidate record we keep, so history is the
 * decision log rather than a transfer log: an approval that never reached a
 * client still appears, with the outcome in `data` and `unknown` as the event
 * type. `seriesId`, `episodeId` and `movieId` are null — a decision does not
 * point at a library row, and matching one by title would attach the event to
 * the wrong file.
 */
export function toHistory(decision: Decision): HistoryResource {
  return {
    id: decision.id,
    seriesId: null,
    episodeId: null,
    movieId: null,
    sourceTitle: decision.subjectName,
    eventType: historyEventType(decision.action, decision.outcome),
    date: decision.at,
    downloadId: null,
    data: {
      mediaType: decision.mediaType,
      subjectKind: decision.subjectKind,
      subjectId: decision.subjectId,
      action: decision.action,
      outcome: decision.outcome,
      gate: decision.gate,
      reason: decision.reason,
      score: decision.score,
    },
  };
}

/** The narrower slice of a v3 profile we can answer; the rest is a documented constant. */
export interface CompatRaterRef {
  readonly id: string;
  readonly version: number;
}

/**
 * A quality profile is a media policy.
 *
 * `items` is empty because our raters place a candidate directly instead of
 * walking an ordered quality list, and `language` is v3's "any" value because
 * this surface never filters on it. The name carries the active rater so a
 * person can see which ladder produced the labels in the record.
 */
export function toQualityProfile(
  mediaType: MediaType,
  rater: CompatRaterRef | null,
): QualityProfileResource {
  const id = qualityProfileIdFor(mediaType);
  return {
    id,
    name: rater === null ? `${mediaType} (no active rater)` : `${mediaType}: ${rater.id} v${rater.version}`,
    upgradeAllowed: false,
    cutoff: id,
    items: [],
    minFormatScore: 0,
    cutoffFormatScore: 0,
    minUpgradeFormatScore: 0,
    language: { id: -1, name: "Unknown" },
    formatItems: [],
  };
}

/** Options for `toRelease`: which side of the library the search was for. */
export interface CompatReleaseOptions {
  readonly seriesId?: number | null;
  readonly movieId?: number | null;
}

/**
 * One search candidate becomes one release resource.
 *
 * The download and info links are dropped on purpose: they carry the indexer's
 * apikey or a tracker passkey, and this API is read from a terminal whose output
 * is logged. The rest is the release as the indexer described it.
 */
export function toRelease(
  candidate: SearchCandidate,
  options: CompatReleaseOptions = {},
): ReleaseResource {
  const offering = candidate.sources[0];
  return {
    guid: candidate.release.guid,
    title: candidate.release.title,
    // v3 ids are integers; ours are strings, so the name is the readable handle.
    indexerId: null,
    indexer: offering?.indexerName ?? candidate.origin.indexerId,
    size: candidate.release.sizeBytes,
    publishDate: candidate.release.publishedAt,
    downloadUrl: null,
    infoUrl: null,
    protocol: candidate.release.protocol,
    infoHash: candidate.release.infoHash,
    seeders: candidate.release.seeders,
    leechers: candidate.release.peers,
    rejected: false,
    rejections: [],
    quality: null,
    languages: [],
    mappedSeriesId: options.seriesId ?? null,
    mappedMovieId: options.movieId ?? null,
    mappedSeasonNumber: null,
    mappedEpisodeNumbers: [],
  };
}

/**
 * The identity a client may print.
 *
 * `appName` names us; `version` names the API generation, because that is what
 * a client switches on. `isNetCore` is true for the same reason: it selects the
 * modern client branch, and this is the modern branch's surface. Fields we do
 * not have (`buildTime`, `branch`) are null rather than copied from a guess.
 */
export function toSystemStatus(input: CompatSystemInput): SystemStatus {
  return {
    appName: COMPAT_APP_NAME,
    instanceName: input.instanceName ?? COMPAT_APP_NAME,
    version: input.version ?? COMPAT_VERSION,
    buildTime: null,
    isDebug: input.debug,
    isProduction: !input.debug,
    // No user table exists here, so no caller is an administrator and none is
    // an interactive console user; both are explicit false rather than a guess.
    isAdmin: false,
    isUserInteractive: false,
    startupPath: input.startupPath,
    appData: input.stateDir,
    osName: input.osName,
    osVersion: input.osVersion,
    isNetCore: true,
    isLinux: input.platform === "linux",
    isOsx: input.platform === "darwin",
    isWindows: input.platform === "win32",
    isDocker: input.docker,
    mode: "console",
    branch: input.branch,
    authentication: input.authentication ? "external" : "none",
    sqliteVersion: input.sqliteVersion,
    migrationVersion: input.schema,
    urlBase: "",
    runtimeVersion: input.runtimeVersion,
    runtimeName: input.runtimeName,
    startTime: input.startTime,
    packageUpdateMechanism: "manual",
    databaseVersion: input.schema,
    databaseType: "sqLite",
  };
}

/**
 * The health a v3 client renders, derived only from what we can check.
 *
 * One rule today: a schema that is behind the code. It is a warning rather than
 * an error because the process still serves reads, and a client that showed it
 * as fatal would hide a working system. An empty list is a valid answer.
 */
export function toHealth(input: CompatSystemInput): HealthResource[] {
  const items: HealthResource[] = [];
  if (input.pending) {
    items.push({
      id: 1,
      source: "database",
      type: "warning",
      message:
        `the database schema is v${input.schema}; v${input.latestSchema} is required ` +
        "and the migration has not run",
      wikiUrl: null,
    });
  }
  return items;
}

/** Options for `toCommand`; the clock is the caller's so the projection stays pure. */
export interface CompatCommandInput {
  readonly id: number;
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
  readonly status: CompatCommandStatus;
  readonly message: string | null;
  readonly exception: string | null;
  readonly trigger: string;
  readonly clientUserAgent: string | null;
  readonly queuedAt: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

function durationOf(startedAt: string | null, endedAt: string | null): string | null {
  if (startedAt === null || endedAt === null) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const total = Math.round((end - start) / 1000);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/**
 * One accepted command becomes the resource a client polls.
 *
 * A command is terminal when `POST` answers — there is no job queue in this
 * process — so `queued`, `started` and `ended` describe the run that already
 * happened. `duration` is formatted `hh:mm:ss` like v3 does, and is null rather
 * than zero when the timestamps cannot be subtracted.
 */
export function toCommand(input: CompatCommandInput): CommandResource {
  return {
    id: input.id,
    name: input.name,
    commandName: input.name,
    message: input.message,
    body: input.body,
    priority: "normal",
    status: input.status,
    queued: input.queuedAt,
    started: input.startedAt,
    ended: input.endedAt,
    duration: durationOf(input.startedAt, input.endedAt),
    exception: input.exception,
    trigger: input.trigger,
    clientUserAgent: input.clientUserAgent,
    stateChangeTime: input.endedAt ?? input.startedAt ?? input.queuedAt,
    sendUpdatesToClient: false,
    updateScheduledTask: false,
    lastExecutionTime: input.endedAt,
  };
}
