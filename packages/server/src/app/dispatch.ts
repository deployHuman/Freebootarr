/**
 * Routes one request through the public routes, the API guard, the router
 * groups in mounting order, and finally static hosting.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppDeps } from "./composition.js";
import { guardApiRequest, handlePublicRoutes, resolveActor } from "./guard.js";
import { handleHosting } from "./hosting.js";
import { handleAdminRoutes } from "./routes-admin.js";
import { handleLibraryRoutes } from "./routes-library.js";
import { handleMediaRoutes } from "./routes-media.js";
import { handleMiscRoutes } from "./routes-misc.js";
import type { MountedHandlers } from "./types.js";

export async function dispatchRequest(
  request: IncomingMessage,
  response: ServerResponse,
  deps: AppDeps,
  handlers: MountedHandlers,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname;
  const method = request.method ?? "GET";

  if (await handlePublicRoutes(request, response, url, path, method, deps, handlers)) return;

  if (!guardApiRequest(request, response, url, path, method, deps)) return;
  const actor = resolveActor(request, path, deps.authEnabled);

  if (
    await handleAdminRoutes(request, response, url, path, method, actor, deps, handlers)
  ) {
    return;
  }
  if (
    await handleMediaRoutes(request, response, url, path, method, actor, deps, handlers)
  ) {
    return;
  }
  if (
    await handleLibraryRoutes(request, response, url, path, method, actor, deps, handlers)
  ) {
    return;
  }
  if (
    await handleMiscRoutes(request, response, url, path, method, actor, handlers)
  ) {
    return;
  }

  handleHosting(response, url, path, method, deps);
}
