/**
 * Platform and admin route group: system, dashboard, diagnostics, plugins,
 * backup, settings, record and the event stream.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { CONFIG } from "@freebootarr/core";
import { applyJobSettings } from "../job-settings.js";
import { applyLogSettings } from "../log-settings.js";
import type { AppDeps } from "./composition.js";
import type { MountedHandlers } from "./types.js";

type AdminDeps = Pick<
  AppDeps,
  "policies" | "pluginAdmin" | "pluginHost" | "jobs" | "wanted" | "providerService" | "logger"
>;

type AdminHandlers = Pick<
  MountedHandlers,
  | "system"
  | "dashboard"
  | "diagnostics"
  | "plugin"
  | "backup"
  | "settings"
  | "record"
  | "eventsStream"
>;

export async function handleAdminRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  actor: string,
  deps: AdminDeps,
  handlers: AdminHandlers,
): Promise<boolean> {
  const onSettingsApplied = (): void => {
    applyLogSettings();
    applyJobSettings(deps.jobs.scheduler);
  };

  if (
    await handlers.system(request, response, url, path, method, { policies: deps.policies })
  ) {
    return true;
  }

  if (
    await handlers.dashboard(request, response, url, path, method, {
      jobs: deps.jobs,
      wanted: deps.wanted,
    })
  ) {
    return true;
  }

  if (
    await handlers.diagnostics(request, response, url, path, method, { policies: deps.policies })
  ) {
    return true;
  }

  if (
    await handlers.plugin(request, response, url, path, method, {
      admin: deps.pluginAdmin,
      host: deps.pluginHost,
      actor,
    })
  ) {
    return true;
  }

  if (
    await handlers.backup(request, response, url, path, method, actor, {
      providers: deps.providerService.store,
      onSettingsApplied,
    })
  ) {
    return true;
  }

  if (
    await handlers.settings(request, response, url, path, method, {
      actor,
      onSettingsApplied,
    })
  ) {
    return true;
  }

  if (
    await handlers.record(request, response, url, path, method, { policies: deps.policies })
  ) {
    return true;
  }

  // Router modules own their own paths and answer false when it is not theirs.
  if (
    await handlers.eventsStream(request, response, url, path, method, {
      pollMs: CONFIG.events.streamPollMs.default,
      heartbeatMs: CONFIG.events.streamHeartbeatMs.default,
      maxPendingEvents: CONFIG.events.streamQueueMax.default,
      pageSize: CONFIG.events.streamPageSize.default,
      retryMs: CONFIG.events.streamRetryMs.default,
      logger: deps.logger,
    })
  ) {
    return true;
  }

  return false;
}
