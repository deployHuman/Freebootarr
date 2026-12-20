/**
 * Recovery over HTTP: what backups exist, a restore preview/apply, and a prune
 * preview/apply. Restore and prune both default to a dry run; `dryRun: false`
 * is the only thing that writes.
 *
 * The filesystem and journal rules live in core's `recovery` module. This
 * router only parses the request, maps a refusal to its status and hands back
 * the structured result.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  listRecovery,
  pruneRecovery,
  RecoveryError,
  restoreRecovery,
} from "@freebootarr/core";
import {
  HttpError,
  dryRunOf,
  integerParam,
  objectBody,
  readJson,
  requireMethod,
  send,
} from "./http.js";

const RECOVERY_PATH = "/api/recovery";
const RESTORE_PATH = "/api/recovery/restore";
const PRUNE_PATH = "/api/recovery/prune";

function recoveryError(error: RecoveryError): HttpError {
  if (error.code === "unknown-item") return new HttpError(404, error.message, { code: error.code });
  if (error.code === "not-restorable") return new HttpError(409, error.message, { code: error.code });
  return new HttpError(500, error.message, { code: error.code });
}

export async function handleRecovery(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  actor: string,
): Promise<boolean> {
  if (path === RECOVERY_PATH) {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(
      response,
      200,
      await listRecovery({
        limit: integerParam(url, "limit"),
        offset: integerParam(url, "offset"),
        actionLimit: integerParam(url, "actionLimit"),
      }),
    );
    return true;
  }

  if (path === RESTORE_PATH) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    if (typeof body.id !== "string" || body.id.trim().length === 0) {
      throw new HttpError(400, "id must be a non-empty string");
    }
    const dryRun = dryRunOf(body);
    try {
      send(response, 200, await restoreRecovery({ id: body.id.trim(), dryRun, actor }));
    } catch (error) {
      if (error instanceof RecoveryError) throw recoveryError(error);
      throw error;
    }
    return true;
  }

  if (path === PRUNE_PATH) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    const dryRun = dryRunOf(body);
    send(response, 200, await pruneRecovery({ dryRun, actor }));
    return true;
  }

  return false;
}
