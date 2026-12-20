/**
 * What the v3 compatibility surface does, and what it deliberately does not.
 *
 * The matrix is code, not prose, so a route cannot exist without being listed
 * and an unlisted route cannot be claimed. This file is the single home for the
 * constants that both the routes and the documentation quote.
 *
 * The supported list is short on purpose. Seerr and Bazarr reach the *arr apps
 * over HTTP, so a compatibility surface is the cheapest migration path — but
 * only the routes we can answer from our own record are supported. Everything
 * else is named here with the reason, because a missing route that returns 404
 * is discoverable while a half-answer that invents data is not.
 */

import { ACTION, MEDIA_TYPES, OUTCOME, type Action, type MediaType, type Outcome } from "../domain.js";
import { MOVIE_FEATURE_DOMAIN_ID } from "../wanted/domains/movie.js";
import { TV_EPISODE_DOMAIN_ID } from "../wanted/domains/tv.js";

/** Every route this surface serves lives under this prefix. */
export const COMPAT_API_ROOT = "/api/v3";

/** Who answers. A client shows this; nothing here claims to be Sonarr. */
export const COMPAT_APP_NAME = "Freebootarr";

/**
 * The API generation, not a product version.
 *
 * Clients switch behaviour on the major version — Bazarr picks the language-
 * profile route, or none, from it — so the value has to name the route family
 * this surface implements. It is `3` because every route under `/api/v3` is the
 * v3 family; the trailing numbers are not a Sonarr build and are not compared
 * against one.
 */
export const COMPAT_VERSION = "3.0.0";

/**
 * The version a *arr client is told, which is not the route family.
 *
 * A client switches behaviour on this string: Seerr fetches `/languageprofile`
 * when the major is ≤ 3 and fails its whole Test when that 404s, and Bazarr
 * takes the 3.x language-profile branch on the same test. Reporting `4.0.0`
 * skips a route neither of us models — and it is true, because the routes are
 * `/api/v3` whether the reported product version is 3 or 4.
 *
 * It lives here, beside `COMPAT_VERSION`, because the two answer different
 * questions and a second copy in the server would drift from this one.
 */
export const COMPAT_REPORTED_VERSION = "4.0.0";

/**
 * A quality profile id is a media policy id.
 *
 * Our raters are the thing Sonarr calls a quality profile: they place a
 * candidate on a ladder. There are exactly three policies, so the ids are fixed
 * by media type and stable across restarts — a derived id (an index into the
 * labels seen so far) would shift the moment a new label appeared, and a client
 * caches these.
 */
export const MEDIA_QUALITY_PROFILE_IDS: Readonly<Record<MediaType, number>> = Object.freeze({
  tv: 1,
  movie: 2,
  music: 3,
});

export function qualityProfileIdFor(mediaType: MediaType): number {
  return MEDIA_QUALITY_PROFILE_IDS[mediaType];
}

/** The reverse lookup, for a profile resource that has only an id. */
export function mediaTypeForProfileId(id: number): MediaType | null {
  for (const mediaType of MEDIA_TYPES) {
    if (MEDIA_QUALITY_PROFILE_IDS[mediaType] === id) return mediaType;
  }
  return null;
}

/**
 * The history vocabulary, adopted from the v3 public contract so a client that
 * switches on the number keeps working. We emit a subset: a decision is
 * recorded for every candidate, including the ones that were never sent to a
 * download client, and those carry `unknown` (0) with the outcome in `data`.
 */
export const HISTORY_EVENT_TYPES = Object.freeze({
  unknown: 0,
  grabbed: 1,
  imported: 3,
  failed: 4,
});

/**
 * One decision becomes at most one history event. A rejection is a failure the
 * client can show; an approval is a grab or an import depending on the action
 * that carried it. Everything else — `monitor`, `search`, `request`, `ignore` —
 * has no v3 event type and is reported as `unknown` rather than dressed as one.
 */
export function historyEventType(action: Action, outcome: Outcome): number {
  if (outcome === OUTCOME.rejected) return HISTORY_EVENT_TYPES.failed;
  if (outcome !== OUTCOME.approved) return HISTORY_EVENT_TYPES.unknown;
  if (action === ACTION.grab) return HISTORY_EVENT_TYPES.grabbed;
  if (action === ACTION.import) return HISTORY_EVENT_TYPES.imported;
  return HISTORY_EVENT_TYPES.unknown;
}

/**
 * The command names a client may post.
 *
 * A wrong name fails silently in a v3 client — it posts, gets 201, and waits —
 * so the list is closed: anything else is refused with 400.
 */
export const COMPAT_COMMANDS = [
  "RefreshSeries",
  "RescanSeries",
  "MissingEpisodeSearch",
  "MoviesSearch",
  "RefreshMonitoredDownloads",
  "RssSync",
] as const;
export type CompatCommandName = (typeof COMPAT_COMMANDS)[number];

export function isCompatCommandName(value: unknown): value is CompatCommandName {
  return typeof value === "string" && (COMPAT_COMMANDS as readonly string[]).includes(value);
}

export interface CompatCommandSpec {
  readonly name: CompatCommandName;
  readonly summary: string;
  /**
   * What the command reaches. `wanted` means a discovery run over the listed
   * domain; `none` means we have no capability behind the name, so it is
   * accepted for client compatibility and reported `aborted` with the reason.
   */
  readonly runs: "wanted" | "none";
  /** The domain a `wanted` command runs, or null. */
  readonly domainId: string | null;
  readonly note: string;
}

export const COMPAT_COMMAND_SPECS: readonly CompatCommandSpec[] = Object.freeze([
  {
    name: "RssSync",
    summary: "Run discovery for the TV domain; TV has no discovery sources, so it reports no sources.",
    runs: "wanted",
    domainId: TV_EPISODE_DOMAIN_ID,
    note: "Kept for client compatibility; it does not grab, because grading a release is the decision engine's job.",
  },
  {
    name: "MissingEpisodeSearch",
    summary: "Run discovery for the TV domain, optionally scoped to one series.",
    runs: "wanted",
    domainId: TV_EPISODE_DOMAIN_ID,
    note: "The same discovery run as RssSync; a seriesId narrows the candidates to that series' episode subjects, while no filter runs the domain.",
  },
  {
    name: "RefreshSeries",
    summary: "Accepted for compatibility; no library refresh exists.",
    runs: "none",
    domainId: null,
    note: "We hold no metadata cache to refresh. The command is recorded and reported aborted rather than silently succeeding.",
  },
  {
    name: "RescanSeries",
    summary: "Accepted for compatibility; no disk scan exists.",
    runs: "none",
    domainId: null,
    note: "Nothing reads the file system to rescan; the library records what the importer placed. Recorded and aborted.",
  },
  {
    name: "MoviesSearch",
    summary: "Run discovery for the movie domain, optionally naming movie ids.",
    runs: "wanted",
    domainId: MOVIE_FEATURE_DOMAIN_ID,
    note: "The requested ids are validated and narrow the candidates to those movie subjects; without the filter the run covers the domain.",
  },
  {
    name: "RefreshMonitoredDownloads",
    summary: "Accepted and completed: the queue is read live, so there is nothing to refresh.",
    runs: "none",
    domainId: null,
    note: "Seerr posts this before every queue read. Refusing it aborted its whole download tracker, so it completes as a no-op.",
  },
]);

export function compatCommandSpec(name: CompatCommandName): CompatCommandSpec {
  const spec = COMPAT_COMMAND_SPECS.find((entry) => entry.name === name);
  if (spec === undefined) throw new Error(`no compat command spec for ${name}`);
  return spec;
}

export interface CompatRoute {
  readonly method: string;
  readonly path: string;
  readonly summary: string;
}

/**
 * The routes that answer. `path` uses `:id` for a path segment and names the
 * query parameters in the summary.
 */
export const COMPAT_SUPPORTED_ROUTES: readonly CompatRoute[] = Object.freeze([
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/system/status`,
    summary: "Product and runtime identity, and the schema version.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/health`,
    summary: "Health warnings we can derive; currently the pending-schema case.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/qualityprofile`,
    summary: "One profile per media policy; ids are fixed by media type.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/rootfolder`,
    summary:
      "The configured import library root, with free space; an empty list when none is set, never an error object.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/tag`,
    summary: "Always a list; empty when no v3 tag resource exists. A client iterates the body, so an error object is fatal.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/series`,
    summary:
      "TV library rows grouped by external identity, with seasons derived from the placed files; filters tvdbId, tmdbId and seriesId.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/series/:id`,
    summary: "One TV library row by its compat id.",
  },
  {
    method: "POST",
    path: `${COMPAT_API_ROOT}/series`,
    summary:
      "Create or update a monitored series row keyed by tvdb:/tmdb: identity; writes the policy, metadata and compat row.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/episode`,
    summary:
      "Episodes derived from the library's TV placements and wanted items; filters seriesId, seasonNumber and episodeIds.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/episode/:id`,
    summary: "One episode by its deterministic compat id.",
  },
  {
    method: "PUT",
    path: `${COMPAT_API_ROOT}/episode/monitor`,
    summary: "Set monitored on a list of episode ids and return the updated episode resources.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/movie`,
    summary: "Movie library rows projected from the placed row; filters tmdbId and movieId.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/movie/:id`,
    summary: "One movie library row by its compat id.",
  },
  {
    method: "POST",
    path: `${COMPAT_API_ROOT}/movie`,
    summary:
      "Create or update a monitored movie row with a provider-prefixed tmdb:/imdb: subject, policy and wanted item.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/queue`,
    summary: "Grabs, paged with page and pageSize.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/history`,
    summary: "Decisions, paged with page and pageSize.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/release`,
    summary: "Indexer search for one seriesId or movieId; read-only, and no links are echoed.",
  },
  {
    method: "POST",
    path: `${COMPAT_API_ROOT}/command`,
    summary: "One of the six documented command names; anything else is 400.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/command`,
    summary: "Commands accepted by this process, newest first.",
  },
  {
    method: "GET",
    path: `${COMPAT_API_ROOT}/command/:id`,
    summary: "One accepted command by id.",
  },
]);

export interface UnsupportedCompatRoute {
  /** The route shape a v3 client would call. */
  readonly route: string;
  /** Why it is not answered. Never "not implemented yet" alone. */
  readonly reason: string;
  /** Whether a client that calls it degrades or breaks. */
  readonly impact: "client keeps working" | "that client flow fails";
}

/**
 * Routes a client may call that this surface does not answer.
 *
 * They are listed because a 404 is a contract too: Seerr adds a series, Bazarr
 * lists episodes, and neither of those is a route we can answer from a record
 * that has no series table. The reason names the missing capability, not the
 * missing code.
 */
export const COMPAT_UNSUPPORTED_ROUTES: readonly UnsupportedCompatRoute[] = Object.freeze([
  {
    route: "PUT /api/v3/series/:id, PUT /api/v3/movie/:id",
    reason:
      "Our record is evidence of a placement, not an editable configuration. Re-monitoring a title would need a monitoring flag the record does not carry.",
    impact: "that client flow fails",
  },
  {
    route: "DELETE /api/v3/series/:id, DELETE /api/v3/movie/:id",
    reason:
      "Deleting a library entry would delete the evidence that a decision placed a file, and deleting files is a disk operation this surface never performs.",
    impact: "that client flow fails",
  },
  {
    route: "GET /api/v3/episodefile",
    reason:
      "Episodes are projected from library placements and carry the placement's row id; an episodefile resource would be a second inventory of the same rows and has no independent fields a client needs.",
    impact: "that client flow fails",
  },
  {
    route: "GET /api/v3/languageprofile",
    reason:
      "We do not model languages on a profile. The reported product version is 4.x, so a current client does not ask for this route at all.",
    impact: "client keeps working",
  },
  {
    route: "GET /api/v3/config/naming, GET /api/v3/config/mediamanagement",
    reason:
      "Naming and media management are the importer's options, not a stored configuration a client may read or change. Reading them would expose a shape we do not have.",
    impact: "client keeps working",
  },
  {
    route: "GET /api/v3/qualitydefinition, GET /api/v3/metadataprofile",
    reason:
      "We have a quality vocabulary and metadata providers, but neither is a v3 resource: our raters have no definition list and a provider is not a profile. Exposing them under these names would misrepresent both.",
    impact: "client keeps working",
  },
  {
    route: "POST /api/v3/release (grab)",
    reason:
      "Grabbing needs a download client chosen by the decision engine, and this surface must not become a second path into it. The release list is read-only and echoes no download URL.",
    impact: "that client flow fails",
  },
  {
    route: "DELETE /api/v3/queue/:id, POST /api/v3/queue/grab/:id",
    reason:
      "The grab manager has no cancel entry point, and a route that wrote a state the manager cannot reach would be a second state machine. The queue is a read model.",
    impact: "client keeps working",
  },
  {
    route: "GET /api/v3/calendar",
    reason:
      "A calendar needs air dates, which need a metadata provider. We never store one.",
    impact: "that client flow fails",
  },
  {
    route: "GET /api/v3/indexer",
    reason:
      "Indexers are providers in our registry, with their own route and secret handling. Re-exposing them here would be a second view of a row that carries credentials.",
    impact: "client keeps working",
  },
  {
    route: "GET /api/v3/log, GET /api/v3/update, POST /api/v3/system/restart",
    reason:
      "Diagnostics and process control belong to our own API, which the CLI already drives. A compat route for them would be a second client of the same operation with a different error shape.",
    impact: "client keeps working",
  },
]);
