/**
 * The plugin host routes: start, stop and report a supervised child process.
 *
 * The host in `core/src/plugins/host.ts` is the supervisor; this module is only
 * the way a person, the dashboard and the CLI reach it. The split matters,
 * because the interesting decisions stay in core: whether a plugin may start at
 * all, how the handshake is bounded, and what a crash records. A route that
 * re-implemented any of those would be a second supervisor.
 *
 * Two choices are deliberate:
 *
 * - **One host per admin instance, process-wide.** A second `PluginHost` would
 *   spawn a second child for the same plugin and keep a second status map; the
 *   dashboard would then show one process while another was running. The map is
 *   keyed by the admin object, so the app's single `PluginAdmin` owns the single
 *   host.
 * - **`GET /api/plugins/:id/host` answers 200 for a plugin that is not running.**
 *   "No live process" is a state, not a missing resource; a 404 would make a
 *   stopped plugin indistinguishable from a typo.
 *
 * The environment is the grant, so it defaults to empty. Nothing from
 * `process.env` reaches a plugin.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { effectiveSettings, isPluginId, PluginHost, PluginHostError } from "@freebootarr/core";
import type { PluginAdmin } from "./plugin-admin.js";
import { HttpError, requireMethod, send } from "./http.js";

export interface PluginHostDeps {
  readonly admin: PluginAdmin;
  /** The granted environment; empty means no variables at all. */
  readonly env?: Readonly<Record<string, string>>;
  /** The actor recorded for a crash-loop deactivation. */
  readonly actor?: string;
}

/** A host owns live children, so there is exactly one per admin instance. */
const hosts = new WeakMap<PluginAdmin, PluginHost>();

export function defaultPluginHostDeps(admin: PluginAdmin): PluginHostDeps {
  return { admin };
}

function hostFor(deps: PluginHostDeps): PluginHost {
  const existing = hosts.get(deps.admin);
  if (existing !== undefined) return existing;

  // No `command` and no `spawn`: the host defaults them to the running Node and
  // a real child. A route must not replace that with an in-process shortcut.
  // The six lifecycle bounds come from effective settings, so an operator can
  // raise a handshake timeout without a rebuild.
  const plugins = effectiveSettings().plugins;
  const host = new PluginHost({
    state: deps.admin.store,
    env: deps.env ?? {},
    readyTimeoutMs: plugins.ready_timeout_ms,
    requestTimeoutMs: plugins.request_timeout_ms,
    maxInFlight: plugins.max_in_flight,
    restartWindowMs: plugins.restart_window_ms,
    restartDelayMs: plugins.restart_delay_ms,
    stopGraceMs: plugins.stop_grace_ms,
    ...(deps.actor === undefined ? {} : { actor: deps.actor }),
  });
  hosts.set(deps.admin, host);
  return host;
}

const HOST_ACTION = /^\/api\/plugins\/([^/]+)\/(run|stop|host)$/;

/**
 * A refusal is a conflict with the plugin's current lifecycle, not a server
 * failure: the request was understood and the host said no, with a code the
 * caller can act on.
 */
function hostFailure(error: unknown): never {
  if (error instanceof PluginHostError) {
    throw new HttpError(409, error.message, { code: error.code });
  }
  throw error;
}

export async function handlePluginHost(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  deps: PluginHostDeps,
): Promise<boolean> {
  if (path === "/api/plugins/host") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { plugins: hostFor(deps).list() });
    return true;
  }

  const match = HOST_ACTION.exec(path);
  if (match === null) return false;

  const id = match[1] ?? "";
  const action = match[2];
  // The id is only a key into the state store; the folder never comes from the
  // request path, so an id that cannot be a manifest id cannot resolve anything.
  if (!isPluginId(id)) throw new HttpError(404, "plugin not found");

  const host = hostFor(deps);

  if (action === "host") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { status: host.status(id) });
    return true;
  }

  if (!requireMethod(request, response, ["POST"])) return true;

  try {
    if (action === "run") {
      send(response, 201, { status: await host.start(id) });
    } else {
      send(response, 200, { status: await host.stop(id) });
    }
  } catch (error) {
    hostFailure(error);
  }
  return true;
}
