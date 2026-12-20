/**
 * Plugin bundle, lifecycle and host routes.
 *
 * The host routes are delegated first; the lifecycle routes are matched in
 * their original order so `validate` is never read as a plugin id.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { BUNDLE_LIMITS, isPluginId } from "@freebootarr/core";
import {
  HttpError,
  booleanParam,
  objectBody,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { pluginHttpError } from "./plugin-admin.js";
import type { PluginAdmin } from "./plugin-admin.js";
import { handlePluginHost, type PluginHostDeps } from "./plugin-host.js";

export interface PluginRouteDeps {
  readonly admin: PluginAdmin;
  readonly host: PluginHostDeps;
  readonly actor: string;
}

function pluginFailure(error: unknown): unknown {
  return pluginHttpError(error) ?? error;
}

export async function handlePluginRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: PluginRouteDeps,
): Promise<boolean> {
  if (path === "/api/plugins/host" || /^\/api\/plugins\/[^/]+\/(run|stop|host)$/.test(path)) {
    if (await handlePluginHost(request, response, url, path, method, deps.host)) return true;
  }

  if (path === "/api/plugins/validate") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request, BUNDLE_LIMITS.maxTotalBytes * 4));
    try {
      send(response, 200, deps.admin.validate(body.files, body.folder));
    } catch (error) {
      throw pluginFailure(error);
    }
    return true;
  }

  if (path === "/api/plugins") {
    if (method === "GET") {
      send(response, 200, {
        dir: deps.admin.dir,
        plugins: deps.admin.list(),
      });
      return true;
    }

    if (method === "POST") {
      // A 1 MiB bundle can serialise larger once JSON escapes backslashes and
      // newlines; the bundle's own limits are the authority on size.
      const body = objectBody(await readJson(request, BUNDLE_LIMITS.maxTotalBytes * 4));
      try {
        send(
          response,
          201,
          deps.admin.install(body.files, deps.actor, body.folder),
        );
      } catch (error) {
        throw pluginFailure(error);
      }
      return true;
    }

    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const pluginActionPath = /^\/api\/plugins\/([^/]+)\/(activate|deactivate|analysis)$/.exec(path);
  if (pluginActionPath !== null) {
    const id = pluginActionPath[1] ?? "";
    const action = pluginActionPath[2];
    // The id is only a key into the state store; the folder never comes from
    // the request. An id that cannot be a manifest id cannot be installed.
    if (!isPluginId(id)) throw new HttpError(404, "plugin not found");

    if (action === "analysis") {
      if (!requireMethod(request, response, ["GET"])) return true;
      try {
        send(response, 200, deps.admin.analysisOf(id));
      } catch (error) {
        throw pluginFailure(error);
      }
      return true;
    }

    if (!requireMethod(request, response, ["POST"])) return true;
    try {
      if (action === "activate") {
        send(response, 200, deps.admin.activate(id, deps.actor));
      } else {
        send(response, 200, {
          plugin: deps.admin.deactivate(id, deps.actor),
        });
      }
    } catch (error) {
      throw pluginFailure(error);
    }
    return true;
  }

  const pluginPath = /^\/api\/plugins\/([^/]+)$/.exec(path);
  if (pluginPath !== null) {
    if (!requireMethod(request, response, ["DELETE"])) return true;
    const id = pluginPath[1] ?? "";
    if (!isPluginId(id)) throw new HttpError(404, "plugin not found");
    try {
      const force = booleanParam(url, "force") === true;
      send(response, 200, {
        removed: deps.admin.remove(id, deps.actor, force),
      });
    } catch (error) {
      throw pluginFailure(error);
    }
    return true;
  }

  return false;
}
