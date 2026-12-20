/**
 * Library and settings-backed route group: scans, adoption, organise, tag
 * repair, artwork cache, radio, the library catalogue, providers, storage, sites
 * and setup.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppDeps } from "./composition.js";
import type { MountedHandlers } from "./types.js";

type LibraryRoutesDeps = Pick<
  AppDeps,
  | "libraryScan"
  | "libraryAdopt"
  | "libraryOrganise"
  | "libraryTagRepair"
  | "artworkCache"
  | "radio"
  | "libraryCatalog"
  | "library"
  | "providers"
  | "storage"
  | "siteDeps"
  | "setupDeps"
>;

type LibraryRouteHandlers = Pick<
  MountedHandlers,
  | "libraryScan"
  | "libraryAdopt"
  | "libraryOrganise"
  | "libraryTagRepair"
  | "artworkCache"
  | "radio"
  | "libraryCatalog"
  | "library"
  | "providers"
  | "storage"
  | "sites"
  | "setup"
>;

export async function handleLibraryRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  actor: string,
  deps: LibraryRoutesDeps,
  handlers: LibraryRouteHandlers,
): Promise<boolean> {
  if (
    await handlers.libraryScan(
      request,
      response,
      url,
      path,
      method,
      deps.libraryScan,
    )
  ) {
    return true;
  }
  if (
    await handlers.libraryAdopt(
      request,
      response,
      path,
      method,
      deps.libraryAdopt,
    )
  ) {
    return true;
  }
  if (
    await handlers.libraryOrganise(
      request,
      response,
      path,
      method,
      deps.libraryOrganise,
    )
  ) {
    return true;
  }
  if (
    await handlers.libraryTagRepair(
      request,
      response,
      path,
      method,
      deps.libraryTagRepair,
    )
  ) {
    return true;
  }
  if (
    await handlers.artworkCache(
      request,
      response,
      url,
      path,
      method,
      deps.artworkCache,
    )
  ) {
    return true;
  }
  if (
    await handlers.radio(request, response, url, path, method, deps.radio)
  ) {
    return true;
  }
  if (
    await handlers.libraryCatalog(
      request,
      response,
      url,
      path,
      method,
      deps.libraryCatalog,
      actor,
    )
  ) {
    return true;
  }
  if (handlers.library(request, response, url, path, method, deps.library)) return true;
  if (
    await handlers.providers(request, response, url, path, method, deps.providers)
  ) {
    return true;
  }
  if (
    await handlers.storage(request, response, url, path, method, deps.storage)
  ) {
    return true;
  }
  if (
    await handlers.sites(request, response, url, path, method, deps.siteDeps)
  ) {
    return true;
  }
  if (
    await handlers.setup(request, response, url, path, method, deps.setupDeps)
  ) {
    return true;
  }

  return false;
}
