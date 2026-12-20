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
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  toHealth,
  toQualityProfile,
  COMPAT_API_ROOT,
  COMPAT_SUPPORTED_ROUTES,
  COMPAT_UNSUPPORTED_ROUTES,
} from "@freebootarr/core";
import { requireMethod, send } from "./http.js";
import { COMPAT_UNVERSIONED_STATUS, compatController, raterOf } from "./compat-v3-helpers.js";
import {
  handleCommandRoute,
  handleEpisodeRoute,
  handleHistoryRoute,
  handleLibraryRoute,
  handleQueueRoute,
  handleReleaseRoute,
} from "./compat-v3-handlers.js";
import { defaultCompatDeps, statusOf, type CompatDeps } from "./compat-v3-deps.js";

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
export { defaultCompatDeps } from "./compat-v3-deps.js";
export type {
  CompatAudit,
  CompatDeps,
  CompatDepsOptions,
  CompatHistorySource,
} from "./compat-v3-deps.js";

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
    return handleEpisodeRoute(request, response, url, segments, deps);
  }

  if (controller === "series" || controller === "movie") {
    return handleLibraryRoute(request, response, url, method, controller, segments, deps);
  }

  if (controller === "queue" && segments.length === 1) {
    return handleQueueRoute(request, response, url, deps);
  }

  if (controller === "history" && segments.length === 1) {
    return handleHistoryRoute(request, response, url, deps);
  }

  if (controller === "release" && segments.length === 1) {
    return handleReleaseRoute(request, response, url, deps);
  }

  if (controller === "command") {
    return handleCommandRoute(request, response, method, segments, deps);
  }

  // A `/api/v3/...` path this surface does not answer: the parent's 404, with
  // the matrix one call away at `/api/v3`.
  return false;
}
