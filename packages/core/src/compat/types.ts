/**
 * The wire shapes of the Sonarr/Radarr v3 compatibility surface.
 *
 * These are **public API shapes**: a route exists, takes these parameters and
 * returns this envelope. The names are facts — a client compiles against them —
 * so they are spelled the way a v3 client spells them. What is deliberately
 * *not* reproduced is the full DTO: every interface here carries only the
 * fields a consumer of this surface actually needs.
 *
 * The rule that shapes every field: **missing data is explicit**. A value we do
 * not hold is `null`, a list we cannot populate is `[]`, and a flag we cannot
 * evaluate is `false`. No field is omitted because "the client probably does
 * not read it": a missing key is indistinguishable from a client bug, while a
 * `null` is a fact the client can branch on. `projection.ts` is the only place
 * that writes these, and it never fills one from a guess.
 */

/** An image slot. A v3 client tolerates an empty list; it cannot tolerate a broken entry. */
export interface CompatImageResource {
  readonly coverType: string;
  readonly url: string;
  readonly remoteUrl: string | null;
}

/**
 * `GET /api/v3/system/status`.
 *
 * `version` is the behavioural switch clients read: it names the *API
 * generation* this surface speaks, not a Sonarr release number. `appName` and
 * `instanceName` name us, so nothing here claims to be Sonarr.
 */
export interface SystemStatus {
  readonly appName: string;
  readonly instanceName: string;
  readonly version: string;
  readonly buildTime: string | null;
  readonly isDebug: boolean;
  readonly isProduction: boolean;
  readonly isAdmin: boolean;
  readonly isUserInteractive: boolean;
  readonly startupPath: string;
  readonly appData: string;
  readonly osName: string;
  readonly osVersion: string;
  readonly isNetCore: boolean;
  readonly isLinux: boolean;
  readonly isOsx: boolean;
  readonly isWindows: boolean;
  readonly isDocker: boolean;
  readonly mode: string;
  readonly branch: string | null;
  readonly authentication: string;
  readonly sqliteVersion: string | null;
  readonly migrationVersion: number;
  readonly urlBase: string;
  readonly runtimeVersion: string;
  readonly runtimeName: string;
  readonly startTime: string;
  readonly packageUpdateMechanism: string;
  readonly databaseVersion: number;
  readonly databaseType: string;
}

/** One entry of `GET /api/v3/health`. */
export interface HealthResource {
  readonly id: number;
  readonly source: string;
  readonly type: "notice" | "warning" | "error";
  readonly message: string;
  readonly wikiUrl: string | null;
}

/**
 * `GET /api/v3/qualityprofile`.
 *
 * A profile here is a media policy, not a user-editable ladder: `items` is
 * empty because our raters rank a candidate directly instead of walking an
 * ordered quality list. `cutoff` equals `id` so a client that requires a
 * non-zero cutoff still parses the resource.
 */
export interface QualityProfileResource {
  readonly id: number;
  readonly name: string;
  readonly upgradeAllowed: boolean;
  readonly cutoff: number;
  readonly items: readonly unknown[];
  readonly minFormatScore: number;
  readonly cutoffFormatScore: number;
  readonly minUpgradeFormatScore: number;
  /** The v3 "any language" value: id -1, name Unknown. We never filter by language here. */
  readonly language: { readonly id: number; readonly name: string };
  readonly formatItems: readonly unknown[];
}

/** One entry of `GET /api/v3/rootfolder`. */
export interface RootFolderResource {
  readonly id: number;
  readonly path: string;
  readonly accessible: boolean;
  readonly freeSpace: number | null;
  readonly totalSpace: number | null;
  readonly unmappedFolders: readonly unknown[];
}

/** The per-season counts a v3 client sums. Zero is a fact here, not a placeholder. */
export interface SeriesStatisticsResource {
  readonly seasonCount: number;
  readonly episodeFileCount: number;
  readonly episodeCount: number;
  readonly totalEpisodeCount: number;
  readonly sizeOnDisk: number;
  readonly percentOfEpisodes: number;
}

export interface SeriesSeasonResource {
  readonly seasonNumber: number;
  readonly monitored: boolean;
  readonly statistics: SeriesStatisticsResource;
}

/**
 * `GET /api/v3/series` and `/series/:id`.
 *
 * Our record is per placed file, not per series, so one resource is one file's
 * subject — see `toSeries`. `seasons` is empty when the season number is not in
 * the record; an invented season would be worse than an obvious gap.
 */
export interface SeriesResource {
  readonly id: number;
  readonly title: string;
  readonly sortTitle: string;
  readonly status: string;
  readonly overview: string | null;
  readonly network: string | null;
  readonly images: readonly CompatImageResource[];
  readonly seasons: readonly SeriesSeasonResource[];
  readonly statistics: SeriesStatisticsResource;
  readonly year: number | null;
  readonly path: string;
  readonly qualityProfileId: number;
  readonly monitored: boolean;
  readonly seasonFolder: boolean;
  readonly runtime: number | null;
  readonly tvdbId: number | null;
  readonly tvMazeId: number | null;
  readonly imdbId: string | null;
  readonly titleSlug: string;
  readonly rootFolderPath: string;
  readonly genres: readonly string[];
  readonly tags: readonly number[];
  readonly added: string;
  readonly hasFile: boolean;
  readonly sizeOnDisk: number;
}

/**
 * `GET /api/v3/movie` and `/movie/:id`.
 *
 * `tmdbId` is `null` because our record never learned one: a compat id is not a
 * metadata id, and reusing ours in that field would make a client look up the
 * wrong film.
 */
export interface MovieResource {
  readonly id: number;
  readonly title: string;
  readonly originalTitle: string;
  readonly sortTitle: string;
  readonly status: string;
  readonly overview: string | null;
  readonly images: readonly CompatImageResource[];
  readonly year: number | null;
  readonly path: string;
  readonly qualityProfileId: number;
  readonly monitored: boolean;
  readonly isAvailable: boolean;
  readonly hasFile: boolean;
  readonly sizeOnDisk: number;
  readonly tmdbId: number | null;
  readonly imdbId: string | null;
  readonly titleSlug: string;
  readonly rootFolderPath: string;
  readonly genres: readonly string[];
  readonly tags: readonly number[];
  readonly added: string;
}

/**
 * `GET /api/v3/episode` and `GET /api/v3/episode/:id`.
 *
 * One library row can cover several episodes (a season pack), so the episode is
 * the unit here, not the row. `episodeFileId` is the library row id, which is
 * the evidence a client can follow; a whole-season marker with no numbers has
 * null episode numbers rather than a fabricated coordinate.
 */
export interface EpisodeResource {
  readonly id: number;
  readonly seriesId: number;
  readonly tvdbId: number | null;
  readonly seasonNumber: number | null;
  readonly episodeNumber: number | null;
  readonly absoluteEpisodeNumber: number | null;
  readonly title: string | null;
  readonly airDate: string | null;
  readonly hasFile: boolean;
  readonly monitored: boolean;
  readonly episodeFileId: number | null;
  readonly unverifiedSceneNumbering: boolean;
  readonly sceneSeasonNumber: number | null;
  readonly sceneAbsoluteEpisodeNumber: number | null;
}

/** The v3 tracked-download states this surface can report. */
export type CompatQueueState = "downloading" | "downloaded" | "failed" | "imported";
export const COMPAT_QUEUE_STATE = {
  downloading: "downloading",
  downloaded: "downloaded",
  failed: "failed",
  imported: "imported",
} as const satisfies Readonly<Record<CompatQueueState, CompatQueueState>>;

/**
 * One record of `GET /api/v3/queue`.
 *
 * `id` is a string because our grab ids are strings; a v3 client treats the id
 * as an opaque handle, and a synthesised integer would collide across restarts.
 * `size`, `sizeleft` and `timeleft` are `null`: the grab record stores the
 * client's state, not its byte counters, and an estimate dressed as a
 * measurement is exactly the kind of invention this surface must not make.
 */
export interface QueueResource {
  readonly id: string;
  readonly seriesId: number | null;
  readonly episodeId: number | null;
  readonly seasonNumber: number | null;
  readonly movieId: number | null;
  readonly title: string | null;
  readonly status: string;
  readonly trackedDownloadStatus: "ok" | "warning" | "error";
  readonly trackedDownloadState: string;
  readonly statusMessages: readonly unknown[];
  readonly size: number | null;
  readonly sizeleft: number | null;
  readonly timeleft: string | null;
  readonly estimatedCompletionTime: string | null;
  readonly downloadId: string | null;
  /** `torrent` or `usenet` in v3; `null` here because a grab never records which. */
  readonly protocol: string | null;
  readonly downloadClient: string | null;
  readonly indexer: string | null;
  readonly outputPath: string | null;
  readonly errorMessage: string | null;
}

/**
 * One record of `GET /api/v3/history`.
 *
 * `eventType` is a stable number (see `HISTORY_EVENT_TYPES`); the fields our
 * record cannot answer (`seriesId`, `episodeId`, `movieId`, `downloadId`) are
 * `null` rather than guessed from a title match.
 */
export interface HistoryResource {
  readonly id: number;
  readonly seriesId: number | null;
  readonly episodeId: number | null;
  readonly movieId: number | null;
  readonly sourceTitle: string;
  readonly eventType: number;
  readonly date: string;
  readonly downloadId: string | null;
  readonly data: Readonly<Record<string, unknown>>;
}

/**
 * One record of `GET /api/v3/release`.
 *
 * `downloadUrl` and `infoUrl` are always `null` here: a Torznab download URL
 * carries the indexer's apikey and a magnet carries a passkey, and this API is
 * read from a terminal whose output is logged. A release is listed so a person
 * can see what the indexers offered; fetching it stays a server action.
 */
export interface ReleaseResource {
  readonly guid: string;
  readonly title: string;
  readonly indexerId: number | null;
  readonly indexer: string;
  readonly size: number | null;
  readonly publishDate: string | null;
  readonly downloadUrl: string | null;
  readonly infoUrl: string | null;
  readonly protocol: string;
  readonly infoHash: string | null;
  readonly seeders: number | null;
  readonly leechers: number | null;
  readonly rejected: boolean;
  readonly rejections: readonly string[];
  readonly quality: unknown;
  readonly languages: readonly unknown[];
  readonly mappedSeriesId: number | null;
  readonly mappedMovieId: number | null;
  readonly mappedSeasonNumber: number | null;
  readonly mappedEpisodeNumbers: readonly number[];
}

/** The terminal-or-active state a command can report; `capabilities.ts` owns the list. */
export type CompatCommandStatus =
  | "queued"
  | "started"
  | "completed"
  | "failed"
  | "aborted"
  | "cancelled";

/**
 * One record of `POST /api/v3/command`, `GET /api/v3/command` and
 * `/command/:id`.
 *
 * A command is terminal by the time `POST` answers, because there is no job
 * queue in this process yet; a poller therefore finds `completed`, `failed` or
 * `aborted` on its first read instead of a `queued` row that can never move.
 * `exception` is set only when the run actually threw.
 */
export interface CommandResource {
  readonly id: number;
  readonly name: string;
  readonly commandName: string;
  readonly message: string | null;
  readonly body: Readonly<Record<string, unknown>>;
  readonly priority: string;
  readonly status: CompatCommandStatus;
  readonly queued: string;
  readonly started: string | null;
  readonly ended: string | null;
  readonly duration: string | null;
  readonly exception: string | null;
  readonly trigger: string;
  readonly clientUserAgent: string | null;
  readonly stateChangeTime: string;
  readonly sendUpdatesToClient: boolean;
  readonly updateScheduledTask: boolean;
  readonly lastExecutionTime: string | null;
}
