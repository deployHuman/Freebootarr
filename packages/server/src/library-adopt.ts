/**
 * Adoption routes: turn chosen preview items into library rows.
 *
 * `POST /api/library/adopt` never touches a media file. It re-checks each
 * item's identity against the scan, writes an `origin = 'adopted'` row for the
 * ones a person chose, and reports the ones that were refused with a stable
 * code. A dry run is the default: a request that forgets `dryRun: false` gets
 * the preview it can inspect, not a write.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  LibraryAdoptRequestError,
  adoptLibraryItems,
  loggerFor,
  type LibraryAdoptRequest,
  type LibraryAdoptResult,
} from "@freebootarr/core";
import {
  HttpError,
  dryRunOf,
  objectBody,
  readJson,
  requireBulkSelection,
  requireMethod,
  send,
} from "./http.js";

export interface LibraryAdoptDeps {
  adopt(request: LibraryAdoptRequest): Promise<LibraryAdoptResult>;
  /** Targeted metadata pass for the screen titles this apply just adopted. */
  onAdopted?: (result: LibraryAdoptResult) => Promise<void> | void;
}

export function defaultLibraryAdoptDeps(): LibraryAdoptDeps {
  return { adopt: (request) => adoptLibraryItems(request) };
}

function adoptRequest(raw: unknown): LibraryAdoptRequest {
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
  return { scanId: body.scanId, items: body.items as number[], dryRun };
}

function adoptFailure(error: unknown): Error {
  if (error instanceof LibraryAdoptRequestError) return new HttpError(400, error.message);
  return error instanceof Error ? error : new Error(String(error));
}

export async function handleLibraryAdopt(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  deps: LibraryAdoptDeps,
): Promise<boolean> {
  if (path !== "/api/library/adopt") return false;
  if (!requireMethod(request, response, ["POST"])) return true;
  try {
    const body = await readJson(request);
    const result = await deps.adopt(adoptRequest(body));
    if (result.dryRun === false && result.counts.adopted > 0 && deps.onAdopted !== undefined) {
      try {
        await deps.onAdopted(result);
      } catch (error) {
        loggerFor("library").warn("post-adopt screen metadata pass failed", {
          scanId: result.scanId,
          adopted: result.counts.adopted,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    send(response, 200, result);
  } catch (error) {
    throw adoptFailure(error);
  }
  return true;
}
