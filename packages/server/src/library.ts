/**
 * Library routes.
 *
 * A router module, not part of `app.ts`: `handleLibrary` returns true when it
 * handled the request and false otherwise, so the parent mounts it with one
 * line and this file knows nothing else about the HTTP surface. The shape is
 * `search.ts`'s, for the same reason: one module per area, a boolean, and no
 * framework.
 *
 * Three read-only routes — the list, one entry by id, and the counts. Recording
 * is not an HTTP action: a library row is written by whatever commits an import,
 * under the decision that approved it, and a POST would be a second way to claim
 * a file was placed. If a future group adds a manual import, the route calls the
 * importer and the importer calls the recorder; this module still only reads.
 *
 * Nothing here touches SQLite. The source is a dependency because the core
 * barrel (`packages/core/src/index.ts`) does not export the library module yet
 * and that file belongs to another workstream; the registration supplies
 * `{ list: listLibraryEntries, get: getLibraryEntry, stats: libraryStats }`.
 * That also keeps this module testable without a database.
 *
 * Paths are returned as the record holds them. They are server-side filesystem
 * paths, which is the point of a library view, and this API is local: the same
 * process owns the disk it reports.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type DecisionQuality,
  type LibraryOrigin,
  type LibraryQuery,
  type MediaType,
  type PlacementResult,
} from "@freebootarr/core";
import {
  HttpError,
  integerParam,
  optionalQueryText,
  requireMediaType,
  requireMethod,
  send,
} from "./http.js";

/** The JSON contract of one library row, field by field. */
export interface LibraryRow {
  readonly id: number;
  readonly recordedAt: string;
  readonly decidedAt: string | null;
  readonly decisionId: number | null;
  readonly origin: LibraryOrigin;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly placedHow: PlacementResult["how"] | "adopted";
  readonly quality: DecisionQuality | null;
  readonly components: Readonly<Record<string, number>> | null;
  readonly revision: { readonly version: number; readonly proper: boolean } | null;
  readonly updatedAt: string | null;
}

export interface LibraryStatsView {
  readonly total: number;
  readonly byMediaType: Readonly<Record<MediaType, number>>;
  readonly byQuality: readonly { readonly label: string; readonly count: number }[];
}

export interface LibraryPageView {
  readonly entries: readonly LibraryRow[];
  readonly limit: number;
  readonly offset: number;
}

/**
 * What the routes need from the record. The three functions are the core
 * library module's own exports; this type only restates their contract so the
 * dependency can be supplied without importing the module by a path the package
 * does not export.
 */
export interface LibraryDeps {
  list(query: LibraryQuery): LibraryPageView;
  get(id: number): LibraryRow | null;
  stats(): LibraryStatsView;
}

function mediaTypeQuery(url: URL): MediaType | undefined {
  const value = optionalQueryText(url, "mediaType");
  return value === undefined ? undefined : requireMediaType(value);
}

function positiveParam(url: URL, name: string): number | undefined {
  const value = integerParam(url, name);
  if (value === undefined) return undefined;
  if (value < 1) throw new HttpError(400, `${name} must be a positive integer`);
  return value;
}

function nonNegativeParam(url: URL, name: string): number | undefined {
  const value = integerParam(url, name);
  if (value === undefined) return undefined;
  if (value < 0) throw new HttpError(400, `${name} must not be negative`);
  return value;
}

function entryIdParam(raw: string | undefined): number {
  // Digits only: `Number("1e3")` and `Number("0x10")` are numbers too, and an
  // id that no reader would type is not an id this route accepts.
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new HttpError(400, "id must be a positive integer");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new HttpError(400, "id must be a positive integer");
  }
  return value;
}

/**
 * Field by field rather than a spread: a new field on the record has to be
 * considered for the API surface instead of leaking by default.
 */
function rowView(row: LibraryRow): Record<string, unknown> {
  return {
    id: row.id,
    recordedAt: row.recordedAt,
    decidedAt: row.decidedAt,
    decisionId: row.decisionId,
    origin: row.origin,
    mediaType: row.mediaType,
    subjectKind: row.subjectKind,
    subjectId: row.subjectId,
    subjectName: row.subjectName,
    path: row.path,
    sizeBytes: row.sizeBytes,
    placedHow: row.placedHow,
    quality: row.quality,
    components: row.components,
    revision: row.revision,
    updatedAt: row.updatedAt,
  };
}

function statsView(stats: LibraryStatsView): Record<string, unknown> {
  return {
    total: stats.total,
    byMediaType: stats.byMediaType,
    byQuality: stats.byQuality,
  };
}

export function handleLibrary(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: LibraryDeps,
): boolean {
  if (path !== "/api/library" && !path.startsWith("/api/library/")) return false;

  if (path === "/api/library") {
    if (!requireMethod(request, response, ["GET"])) return true;

    const page = deps.list({
      mediaType: mediaTypeQuery(url),
      text: optionalQueryText(url, "q"),
      quality: optionalQueryText(url, "quality"),
      limit: positiveParam(url, "limit"),
      offset: nonNegativeParam(url, "offset"),
    });

    send(response, 200, {
      entries: page.entries.map(rowView),
      // The effective values, not the requested ones: the record clamps a
      // limit it will not honour, and a caller paging on the request instead
      // of the answer would skip rows.
      page: { limit: page.limit, offset: page.offset, returned: page.entries.length },
    });
    return true;
  }

  if (path === "/api/library/stats") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { stats: statsView(deps.stats()) });
    return true;
  }

  const entryPath = /^\/api\/library\/([^/]+)$/.exec(path);
  if (entryPath === null) return false;
  if (!requireMethod(request, response, ["GET"])) return true;

  const entry = deps.get(entryIdParam(entryPath[1]));
  if (entry === null) throw new HttpError(404, "library entry not found");
  send(response, 200, { entry: rowView(entry) });
  return true;
}
