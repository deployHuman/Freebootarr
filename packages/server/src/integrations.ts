/**
 * Integration-instance routes.
 *
 * A router module, like `wanted.ts`: `handleIntegrations` returns true when it
 * handled the request and false otherwise, so the process entry point wires it
 * without this file knowing the rest of the surface. It is deliberately not
 * mounted here — `app.ts` belongs to another workstream.
 *
 * Secrets are accepted in a request body and never echoed. A list response
 * carries `hasApiKey`; a failed test carries a kind and a message, not the
 * upstream body. The app provides authenticated attribution for audited writes.
 *
 * The implementation lives under `./integrations/`, split by responsibility:
 * the store singleton and qBittorrent compatibility view, failure mapping and
 * field validation, media-server port construction, connection testing,
 * create/update/remove mutations and the route groups. This module stays the
 * stable router entry and re-exports every symbol callers already import.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ProviderService } from "@freebootarr/core";
import { requireMethod } from "./http.js";
import { removeIntegrationInstance } from "./integrations/mutations.js";
import { handleIntegrationCollectionRoutes } from "./integrations/routes-collection.js";
import { handleIntegrationConnectionRoutes } from "./integrations/routes-connection.js";
import { handleIntegrationPlaylistRoutes } from "./integrations/routes-playlists.js";

export { QBIT_PROVIDER_PREFIX, integrationInstanceOr404, integrationStore, isQbitProvider, qbitIntegrationForProvider } from "./integrations/store.js";
export { integrationFailure } from "./integrations/failure.js";
export { mediaServerFor } from "./integrations/media-server.js";
export { testIntegrationInstance } from "./integrations/testing.js";

export async function handleIntegrations(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  service?: ProviderService,
  actor = "ui:local",
): Promise<boolean> {
  if (path !== "/api/integrations" && !path.startsWith("/api/integrations/")) return false;

  if (await handleIntegrationCollectionRoutes(request, response, path, method, service, actor)) return true;
  if (await handleIntegrationConnectionRoutes(request, response, url, path, service, actor)) return true;
  if (await handleIntegrationPlaylistRoutes(request, response, path, service, actor)) return true;

  const itemPath = /^\/api\/integrations\/([^/]+)$/.exec(path);
  if (itemPath !== null) {
    if (!requireMethod(request, response, ["DELETE"])) return true;
    const id = decodeURIComponent(itemPath[1] ?? "");
    removeIntegrationInstance(response, id, service);
    return true;
  }

  return false;
}
