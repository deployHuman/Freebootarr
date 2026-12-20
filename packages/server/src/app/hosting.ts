/**
 * Static and SPA hosting: the API's JSON root, the built dashboard and the
 * fallback for a tree that has no UI build.
 */

import type { ServerResponse } from "node:http";
import { userVersion } from "@freebootarr/core";
import { HttpError, booleanParam, send } from "../http.js";
import { serveStatic } from "../static.js";
import type { AppDeps } from "./composition.js";

export function handleHosting(
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: Pick<AppDeps, "uiDir">,
): void {
  if (path.startsWith("/api/")) {
    throw new HttpError(404, "not found");
  }

  // `?json=1` keeps a machine-readable index for the API root without a UI.
  if (path === "/" && booleanParam(url, "json") === true) {
    send(response, 200, { name: "freebootarr-api", schema: userVersion() });
    return;
  }

  if (deps.uiDir !== null && serveStatic(deps.uiDir, path, method, response)) return;

  if (path === "/") {
    send(response, 200, {
      name: "freebootarr-api",
      schema: userVersion(),
      note: "the UI is not built; run npm run build to serve it",
      endpoints: ["/health", "/api"],
    });
    return;
  }

  throw new HttpError(404, "not found");
}
