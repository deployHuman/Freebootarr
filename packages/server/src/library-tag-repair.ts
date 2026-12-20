/**
 * Tag repair route: a preview by default, an explicit confirmed write.
 *
 * The core owns the policy; this file only validates the request shape and maps
 * a refusal to the status that tells a caller whether the request or the
 * server's state was wrong.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  TagRepairError,
  repairLibraryTags,
  type TagRepairRequest,
  type TagRepairResult,
} from "@freebootarr/core";
import { HttpError, dryRunOf, objectBody, readJson, requireMethod, send } from "./http.js";

export interface LibraryTagRepairDeps {
  repair(request: TagRepairRequest): Promise<TagRepairResult>;
}

export function defaultLibraryTagRepairDeps(): LibraryTagRepairDeps {
  return { repair: (request) => repairLibraryTags(request) };
}

function repairRequest(raw: unknown): TagRepairRequest {
  const body = objectBody(raw);
  if (typeof body.scanId !== "string" || body.scanId.length === 0) {
    throw new HttpError(400, "scanId is required");
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new HttpError(400, "items must be a non-empty array of scan item ids");
  }
  for (const [index, value] of body.items.entries()) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new HttpError(400, `items[${index}] must be a positive integer`);
    }
  }
  const dryRun = dryRunOf(body);
  let confirm = false;
  if (body.confirm !== undefined) {
    if (typeof body.confirm !== "boolean") throw new HttpError(400, "confirm must be true or false");
    confirm = body.confirm;
  }
  return { scanId: body.scanId, items: body.items as number[], dryRun, confirm };
}

function repairFailure(error: unknown): Error {
  if (!(error instanceof TagRepairError)) {
    return error instanceof Error ? error : new Error(String(error));
  }
  if (error.code === "scan-not-found") {
    return new HttpError(404, error.message, { code: error.code });
  }
  if (error.code === "tags-disabled" || error.code === "confirm-required" || error.code === "too-many-items") {
    return new HttpError(409, error.message, { code: error.code });
  }
  return new HttpError(400, error.message, { code: error.code });
}

export async function handleLibraryTagRepair(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: LibraryTagRepairDeps,
): Promise<boolean> {
  if (path !== "/api/library/tag-repair") return false;
  if (!requireMethod(request, response, ["POST"])) return true;
  try {
    const result = await deps.repair(repairRequest(await readJson(request)));
    send(response, 200, result);
  } catch (error) {
    throw repairFailure(error);
  }
  return true;
}
