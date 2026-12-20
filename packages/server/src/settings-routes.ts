/**
 * Settings export, apply, history, read/write and reset routes.
 *
 * The caller passes the actor and a post-apply callback: the route module does
 * not reach back into the scheduler or log configuration.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULTS,
  applySettingsDocument,
  describeSettings,
  enabledMediaTypes,
  exportSettings,
  leafKeys,
  publicSettingsValues,
  resetSetting,
  settingsHistory,
  writeSettings,
  type SettingUpdate,
} from "@freebootarr/core";
import {
  HttpError,
  booleanParam,
  integerParam,
  isRecord,
  objectBody,
  queryValue,
  readJson,
  requireMethod,
  requireText,
  send,
} from "./http.js";

export interface SettingsRouteDeps {
  readonly actor: string;
  readonly onSettingsApplied: () => void;
}

function parseUpdates(value: unknown): SettingUpdate[] {
  if (!Array.isArray(value)) throw new HttpError(400, "updates must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new HttpError(400, `updates[${index}] must be an object`);
    const key = requireText(entry.key, `updates[${index}].key`);
    const rawNote = entry.note;
    let note: string | null;
    if (rawNote === undefined || rawNote === null) {
      note = null;
    } else if (typeof rawNote === "string") {
      note = rawNote;
    } else {
      throw new HttpError(400, `updates[${index}].note must be a string or null`);
    }
    return { key, value: entry.value, note };
  });
}

export async function handleSettingsRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: SettingsRouteDeps,
): Promise<boolean> {
  if (path === "/api/settings/export") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, exportSettings());
    return true;
  }

  // A document write, not a second settings model: the same planner and the
  // same `writeSettings` the PATCH route uses, so a preview here cannot
  // describe a different batch than the apply it previews.
  if (path === "/api/settings/apply") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const dryRun = booleanParam(url, "dryRun") === true;
    const result = applySettingsDocument(body, deps.actor, { dryRun });
    if (!result.ok) {
      throw new HttpError(400, "settings were refused; nothing was written", result.errors);
    }
    if (!dryRun) {
      deps.onSettingsApplied();
    }
    send(response, 200, result.result);
    return true;
  }

  if (path === "/api/settings/history") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const key = queryValue(url, "key");
    send(response, 200, {
      changes: settingsHistory(key, integerParam(url, "limit") ?? 50),
    });
    return true;
  }

  if (path === "/api/settings") {
    if (method === "GET") {
      send(response, 200, {
        settings: describeSettings(),
        values: publicSettingsValues(),
        defaults: DEFAULTS,
        leafKeys: leafKeys(),
        actor: deps.actor,
        // Which scopes are live, on the payload that describes the scopes.
        // The settings page filters its tabs from this, so it needs no second
        // read: a page that fetched `/api/media` as well had two async loads to
        // reconcile and its spec could not settle.
        enabledMediaTypes: enabledMediaTypes(),
      });
      return true;
    }

    if (method === "PATCH") {
      const body = objectBody(await readJson(request));
      const updates = parseUpdates(body.updates);

      const result = writeSettings(updates, deps.actor);
      if (!result.ok) {
        throw new HttpError(400, "settings were refused; nothing was written", result.errors);
      }
      deps.onSettingsApplied();

      send(response, 200, { changed: result.changed, settings: describeSettings() });
      return true;
    }

    requireMethod(request, response, ["GET", "PATCH"]);
    return true;
  }

  const settingPath = /^\/api\/settings\/([^/]+)$/.exec(path);
  if (settingPath !== null) {
    if (!requireMethod(request, response, ["DELETE"])) return true;
    const key = decodeURIComponent(settingPath[1] ?? "");
    const reset = resetSetting(key, deps.actor);
    if (!reset) throw new HttpError(404, `no override exists for ${key}`);
    deps.onSettingsApplied();
    send(response, 200, { reset: true, key, settings: describeSettings() });
    return true;
  }

  return false;
}
