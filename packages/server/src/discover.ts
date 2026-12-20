/**
 * Discover → New routes.
 *
 * The browse and search reads are TMDB lists annotated with local state; they
 * never write. Want and Dismiss are the two mutations: Want writes the metadata
 * cache, provider alias, subject policy and wanted items; Dismiss writes the
 * cache, alias and a `never` policy so the candidate disappears from shelves.
 * Local ownership is checked first so Want cannot create a duplicate for a
 * title the library already has, even when the library row carries another
 * provider's id.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { LOCAL_ACTOR } from "./auth.js";
import { HttpError, objectBody, readJson, requireMethod } from "./http.js";
import { handleAvailability } from "./discover/availability.js";
import { handleBrowse, handleSearch, handleShelf } from "./discover/browse.js";
import type { DiscoverDeps } from "./discover/deps.js";
import { handleDetails } from "./discover/details.js";
import { handleFetch } from "./discover/fetch.js";
import { handleMusic } from "./discover/music.js";
import { handleOptions } from "./discover/options.js";
import { handleDismiss, handleWant } from "./discover/want.js";

export { discoverDepsFor } from "./discover/deps.js";
export type { DiscoverDeps, DiscoverDepsOptions } from "./discover/deps.js";

/** The settings pickers' vocabulary route; named once for the router and `/api`. */
export const DISCOVER_OPTIONS_PATH = "/api/discover/options";

export async function handleDiscover(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: DiscoverDeps,
  actor = LOCAL_ACTOR,
): Promise<boolean> {
  if (!path.startsWith("/api/discover")) return false;

  if (path === DISCOVER_OPTIONS_PATH) {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleOptions(response, deps);
    return true;
  }

  if (path === "/api/discover") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleBrowse(response, url, deps);
    return true;
  }

  if (path === "/api/discover/shelf") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleShelf(response, url, deps);
    return true;
  }

  if (path === "/api/discover/search") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleSearch(response, url, deps);
    return true;
  }

  if (path === "/api/discover/availability") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleAvailability(response, deps, body);
    return true;
  }

  if (path === "/api/discover/fetch") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleFetch(response, deps, body, actor);
    return true;
  }

  if (path === "/api/discover/details") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleDetails(response, url, deps);
    return true;
  }

  if (path === "/api/discover/music") {
    if (!requireMethod(request, response, ["GET"])) return true;
    handleMusic(response, deps);
    return true;
  }

  if (path === "/api/discover/want") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleWant(response, deps, body, actor);
    return true;
  }

  if (path === "/api/discover/dismiss") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleDismiss(response, deps, body, actor);
    return true;
  }

  throw new HttpError(404, "not found");
}
