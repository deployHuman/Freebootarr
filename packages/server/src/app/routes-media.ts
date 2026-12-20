/**
 * Media and discovery route group: wanted, discover, integrations, download
 * clients, jobs, compatibility, search, parsing, metadata, subtitles, taste,
 * acquisition and downloads.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { resolveSubjectUrl } from "../subject-url.js";
import type { AppDeps } from "./composition.js";
import type { MountedHandlers } from "./types.js";

type MediaDeps = Pick<
  AppDeps,
  | "wanted"
  | "metadataDeps"
  | "discover"
  | "providerService"
  | "jobs"
  | "compatDeps"
  | "siteSearch"
  | "logger"
  | "securityDeps"
  | "subtitleDeps"
  | "taste"
  | "acquisition"
  | "downloads"
>;

type MediaHandlers = Pick<
  MountedHandlers,
  | "wanted"
  | "discover"
  | "integrations"
  | "qbit"
  | "downloadFolders"
  | "jobs"
  | "compat"
  | "search"
  | "parse"
  | "security"
  | "metadata"
  | "subtitles"
  | "decide"
  | "taste"
  | "acquisition"
  | "downloads"
>;

export async function handleMediaRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  actor: string,
  deps: MediaDeps,
  handlers: MediaHandlers,
): Promise<boolean> {
  if (
    await handlers.wanted(
      request,
      response,
      url,
      path,
      method,
      deps.wanted,
      (text) => resolveSubjectUrl(deps.metadataDeps, text),
      actor,
    )
  ) {
    return true;
  }
  if (
    await handlers.discover(request, response, url, path, method, deps.discover, actor)
  ) {
    return true;
  }
  if (
    await handlers.integrations(
      request,
      response,
      url,
      path,
      method,
      deps.providerService,
      actor,
    )
  ) {
    return true;
  }
  if (
    await handlers.qbit(request, response, url, path, method, deps.providerService)
  ) {
    return true;
  }
  if (
    await handlers.downloadFolders(
      request,
      response,
      url,
      path,
      method,
      deps.providerService,
      actor,
    )
  ) {
    return true;
  }
  if (await handlers.jobs(request, response, url, path, method, deps.jobs)) return true;
  // Mounted last: the compat surface claims `/api/v3/...` and must not shadow
  // one of our own routes.
  if (
    await handlers.compat(request, response, url, path, method, deps.compatDeps)
  ) {
    return true;
  }
  if (
    await handlers.search(request, response, url, path, method, () => ({
      ...deps.siteSearch.source(),
      logger: deps.logger,
    }))
  ) {
    return true;
  }
  if (await handlers.parse(request, response, url, path, method)) return true;
  if (
    await handlers.security(request, response, path, method, deps.securityDeps)
  ) {
    return true;
  }
  if (
    await handlers.metadata(request, response, url, path, method, deps.metadataDeps)
  ) {
    return true;
  }
  if (
    await handlers.subtitles(
      request,
      response,
      url,
      path,
      method,
      deps.subtitleDeps,
      actor,
    )
  ) {
    return true;
  }
  if (await handlers.decide(request, response, url, path, method)) return true;
  if (
    await handlers.taste(request, response, url, path, method, {
      ...deps.taste,
      actor,
    })
  ) {
    return true;
  }
  if (
    await handlers.acquisition(
      request,
      response,
      url,
      path,
      method,
      deps.acquisition,
    )
  ) {
    return true;
  }
  if (
    await handlers.downloads(
      request,
      response,
      url,
      path,
      method,
      deps.downloads,
    )
  ) {
    return true;
  }

  return false;
}
