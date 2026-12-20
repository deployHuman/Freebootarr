/**
 * List and implementation-picker routes plus the create/update entry point.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  listMediaServerImplementations,
  mediaServerImplementationView,
  type ProviderService,
} from "@freebootarr/core";
import { requireMethod, send } from "../http.js";
import { addOrUpdate } from "./mutations.js";
import { integrationStore, isQbitProvider, providerInstance } from "./store.js";

export async function handleIntegrationCollectionRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  method: string,
  service: ProviderService | undefined,
  actor: string,
): Promise<boolean> {
  if (path === "/api/integrations/implementations") {
    // The picker, the integrations form and the CLI all render from this list.
    // It is the media-server counterpart of `/api/providers/implementations`,
    // and the `client` factory is stripped: a function is not a wire shape.
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      implementations: listMediaServerImplementations().map(mediaServerImplementationView),
    });
    return true;
  }

  if (path === "/api/integrations") {
    if (method === "GET") {
      const providerViews = service?.list({ kind: "download-client" })
        .filter(isQbitProvider)
        .map(providerInstance) ?? [];
      const instances = [...integrationStore().list(), ...providerViews];
      send(response, 200, {
        instances,
        envFallback: instances.some((instance) => instance.source === "env"),
      });
      return true;
    }
    if (method === "POST") {
      await addOrUpdate(request, response, service, actor);
      return true;
    }
    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  return false;
}
