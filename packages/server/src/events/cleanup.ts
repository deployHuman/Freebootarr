/**
 * Event log retention over HTTP: the cleanup preview state and the
 * preview/apply prune. A preview is the default; `dryRun: false` and, for a
 * full wipe, the typed confirmation are the only things that delete rows.
 *
 * The trigger-safe deletion lives in core's `event-cleanup` module. This
 * router validates the request shape and maps a core refusal to a 400.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DELETE_ALL_EVENTS_CONFIRMATION,
  EVENT_PRUNE_SCOPE,
  eventRetentionStats,
  isEventPruneScope,
  pruneEvents,
  type EventClassId,
  type EventPruneScope,
} from "@freebootarr/core";
import { HttpError, dryRunOf, objectBody, readJson, requireMethod, send } from "../http.js";

const CLEANUP_PATH = "/api/events/cleanup";
const PRUNE_PATH = "/api/events/prune";

export async function handleEventCleanup(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  actor: string,
): Promise<boolean> {
  if (path === CLEANUP_PATH) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, eventRetentionStats());
    return true;
  }

  if (path === PRUNE_PATH) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    if (!isEventPruneScope(body.scope)) {
      throw new HttpError(400, "scope must be retention, before or all");
    }
    const scope: EventPruneScope = body.scope;
    const dryRun = dryRunOf(body);
    if (
      scope === EVENT_PRUNE_SCOPE.all &&
      !dryRun &&
      body.confirm !== DELETE_ALL_EVENTS_CONFIRMATION
    ) {
      throw new HttpError(
        400,
        `confirm must be ${JSON.stringify(DELETE_ALL_EVENTS_CONFIRMATION)} to delete all events`,
        { code: "confirmation-required" },
      );
    }
    try {
      const result = pruneEvents({
        scope,
        dryRun,
        ...(body.before === undefined ? {} : { before: body.before as string }),
        ...(body.eventClass === undefined
          ? {}
          : { eventClass: body.eventClass as EventClassId }),
        ...(body.confirm === undefined ? {} : { confirm: body.confirm as string }),
        actor,
      });
      send(response, 200, result);
    } catch (error) {
      if (error instanceof TypeError) throw new HttpError(400, error.message);
      throw error;
    }
    return true;
  }

  return false;
}
