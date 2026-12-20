/**
 * Organise routes: a seen plan, an explicit apply, and a journaled undo.
 *
 * A request that omits `dryRun` gets the plan. `dryRun: false` applies it, and
 * only then does a `runId` exist to undo. The bulk guard is the import's, so a
 * plan with too many targets is refused wholesale until `allowBulk` says the
 * number was meant.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  OrganiseRequestError,
  organiseLibraryItems,
  undoOrganiseRun,
  type OrganisePlan,
  type OrganiseRequest,
  type UndoPlan,
} from "@freebootarr/core";
import { toError } from "./failure-http.js";
import {
  HttpError,
  dryRunOf,
  objectBody,
  readJson,
  requireBulkSelection,
  requireMethod,
  send,
} from "./http.js";

export interface LibraryOrganiseDeps {
  organise(request: OrganiseRequest): Promise<OrganisePlan>;
  undo(runId: string, options: { dryRun: boolean }): Promise<UndoPlan>;
}

export function defaultLibraryOrganiseDeps(): LibraryOrganiseDeps {
  return {
    organise: (request) => organiseLibraryItems(request),
    undo: (runId, options) => undoOrganiseRun(runId, { dryRun: options.dryRun }),
  };
}

function organiseRequest(raw: unknown): OrganiseRequest {
  const body = objectBody(raw);
  if (typeof body.scanId !== "string" || body.scanId.length === 0) {
    throw new HttpError(400, "scanId is required");
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new HttpError(400, "items must be a non-empty array of scan item ids");
  }
  requireBulkSelection(body.items.length, "items");
  for (const [index, value] of body.items.entries()) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new HttpError(400, `items[${index}] must be a positive integer`);
    }
  }
  const dryRun = dryRunOf(body);
  let allowBulk: boolean | undefined;
  if (body.allowBulk !== undefined) {
    if (typeof body.allowBulk !== "boolean") {
      throw new HttpError(400, "allowBulk must be true or false");
    }
    allowBulk = body.allowBulk;
  }
  let template: string | undefined;
  if (body.template !== undefined) {
    if (typeof body.template !== "string" || body.template.trim().length === 0) {
      throw new HttpError(400, "template must be a non-empty string");
    }
    template = body.template;
  }
  return {
    scanId: body.scanId,
    items: body.items as number[],
    dryRun,
    ...(allowBulk === undefined ? {} : { allowBulk }),
    ...(template === undefined ? {} : { template }),
  };
}

function organiseFailure(error: unknown): Error {
  if (error instanceof OrganiseRequestError) return new HttpError(400, error.message);
  return toError(error);
}

function runIdParam(raw: string | undefined): string {
  if (raw === undefined || raw.length === 0 || raw.length > 128) {
    throw new HttpError(400, "run id is required");
  }
  return decodeURIComponent(raw);
}

export async function handleLibraryOrganise(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: LibraryOrganiseDeps,
): Promise<boolean> {
  if (path === "/api/library/organise") {
    if (!requireMethod(request, response, ["POST"])) return true;
    try {
      const body = await readJson(request);
      const plan = await deps.organise(organiseRequest(body));
      send(response, 200, plan);
    } catch (error) {
      throw organiseFailure(error);
    }
    return true;
  }

  const undo = /^\/api\/library\/organise\/([^/]+)\/undo$/.exec(path);
  if (undo !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const runId = runIdParam(undo[1]);
    let dryRun = true;
    try {
      const body = await readJson(request);
      if (body !== null && body !== undefined) {
        dryRun = dryRunOf(objectBody(body));
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      dryRun = true;
    }
    try {
      const plan = await deps.undo(runId, { dryRun });
      send(response, 200, plan);
    } catch (error) {
      throw organiseFailure(error);
    }
    return true;
  }

  return false;
}
