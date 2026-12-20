/**
 * The catalog read routes and the policy/review writes.
 *
 * The router is deliberately separate from `library.ts`: that module reports
 * files, this one reports titles. A title route mounted after the file route
 * would be parsed as an entry id ("catalog" is not a number), so the app mounts
 * this module first.
 *
 * The list is a page of the `catalog_titles` projection, whose rows
 * `buildCatalog` derives. The drawer and the policy toggle ask about one
 * subject; neither rebuilds the library.
 *
 * Route families live in sibling `library-catalog-*` modules; this file keeps
 * the dispatch order and the catalog/detail/episodes/backfill/policy routes.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  EVENT_TYPE,
  LIBRARY_POLICY_CHANGED_EVENT,
  METADATA_REFRESH_RUN_STATE,
  PolicyRequestError,
  appendEvent,
  applyPolicyUpdate,
  messageOf,
  queryCatalog,
  selectCatalogPage,
  selectMusicEnrichment,
  trackingAllowedForMedia,
  validatePolicyUpdate,
  type CatalogTitle,
  type LibraryBackfillReport,
} from "@freebootarr/core";
import {
  HttpError,
  bodyRecordOrEmpty,
  dryRunOf,
  isRecord,
  listPageBounds,
  optionalQueryText,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import type { LibraryCatalogDeps } from "./library-catalog-deps.js";
import { handleLibraryCatalogArtwork } from "./library-catalog-artwork.js";
import { libraryTitleMetadata } from "./library-catalog-detail.js";
import { handleLibraryCatalogMetadata } from "./library-catalog-metadata.js";
import { handleLibraryCatalogMusic } from "./library-catalog-music.js";
import {
  catalogKeyParam,
  optionalCatalogKeys,
  optionalEnrichLimit,
  optionalEnrichOffset,
  optionalMediaType,
  optionalMediaTypeValue,
  optionalSort,
  optionalStatus,
} from "./library-catalog-request.js";
import { handleLibraryCatalogReview } from "./library-catalog-review.js";

export type { LibraryCatalogDeps } from "./library-catalog-deps.js";
export { convertMusicArtwork } from "./library-catalog-artwork.js";

export async function handleLibraryCatalog(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: LibraryCatalogDeps,
  actor: string,
): Promise<boolean> {
  if (await handleLibraryCatalogArtwork(request, response, path, deps)) return true;

  if (path === "/api/library/catalog") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const bounds = listPageBounds(url);
    const withFiles = queryValue(url, "withFiles");
    if (withFiles !== undefined && withFiles !== "true" && withFiles !== "false") {
      throw new HttpError(400, "withFiles must be true or false");
    }
    // The page is the projection: filter, order and slice rows that a rebuild
    // already derived with the catalog's own rules. The drawer and the policy
    // toggle name one key instead (`queryCatalog` with a catalog key below), so
    // neither route pays for the whole library any more.
    const page = selectCatalogPage(deps, {
      ...(optionalMediaType(url) === undefined ? {} : { mediaType: optionalMediaType(url) }),
      ...(optionalStatus(url) === undefined ? {} : { status: optionalStatus(url) }),
      ...(withFiles === "true" ? { withFiles: true } : {}),
      ...(optionalQueryText(url, "q") === undefined ? {} : { text: optionalQueryText(url, "q") }),
      sort: optionalSort(url),
      limit: bounds.limit,
      offset: bounds.offset,
    });
    send(response, 200, page);
    return true;
  }

  const detail = /^\/api\/library\/catalog\/([^/]+)$/.exec(path);
  if (detail !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const catalogKey = catalogKeyParam(detail[1]);
    const page = queryCatalog(deps, { catalogKey, limit: 1, offset: 0, sort: "recent" });
    const title = page.titles[0];
    if (title === undefined) throw new HttpError(404, "catalog title not found");
    // The drawer shows the newest few; the review page is where the full list
    // lives. The size is the list default rather than a fourth page bound.
    const candidates = deps.candidates({
      catalogKey,
      limit: CONFIG.list.defaultLimit.default,
      offset: 0,
    }).candidates;
    const enrichment = title.mediaType === "music" ? selectMusicEnrichment(catalogKey) : null;
    send(response, 200, {
      title,
      files: deps.filesFor(title),
      candidates,
      metadata: libraryTitleMetadata(deps.metadataByKey(catalogKey)),
      musicEnrichment:
        enrichment === null
          ? null
          : {
              status: enrichment.status,
              releaseMbid: enrichment.release_mbid,
              lastError: enrichment.last_error,
              attempts: enrichment.attempts,
              updatedAt: enrichment.updated_at,
              runId: enrichment.run_id,
            },
    });
    return true;
  }

  if (await handleLibraryCatalogReview(request, response, url, path, deps, actor)) return true;
  if (await handleLibraryCatalogMetadata(request, response, path, deps, actor)) return true;

  if (path === "/api/library/episodes") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const bounds = listPageBounds(url);
    const seriesKey = optionalQueryText(url, "seriesKey");
    const seasonRaw = queryValue(url, "season");
    const seasonNumber =
      seasonRaw === undefined || seasonRaw.trim() === ""
        ? undefined
        : /^\d+$/.test(seasonRaw.trim())
          ? Number(seasonRaw.trim())
          : (() => {
              throw new HttpError(400, "season must be a non-negative integer");
            })();
    const report = deps.episodes({
      ...(seriesKey === undefined ? {} : { seriesKey }),
      ...(seasonNumber === undefined ? {} : { seasonNumber }),
      ...(optionalQueryText(url, "q") === undefined ? {} : { text: optionalQueryText(url, "q") }),
      limit: bounds.limit,
      offset: bounds.offset,
    });
    send(response, 200, report);
    return true;
  }

  if (path === "/api/library/backfill") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = bodyRecordOrEmpty(body);
    const dryRun = dryRunOf(raw);
    const mediaType = optionalMediaTypeValue(raw.mediaType);
    const offset = optionalEnrichOffset(raw.offset);
    const maxLimit =
      CONFIG.library.backfillLimit.max ?? CONFIG.library.backfillLimit.default;
    const limit = optionalEnrichLimit(raw.limit, maxLimit, CONFIG.library.backfillLimit.default);
    const catalogKeys = optionalCatalogKeys(raw.catalogKeys);
    const runId = `backfill-${randomUUID()}`;
    const startedAt = deps.now();
    const scope = {
      kind: "library.backfill",
      dryRun,
      limit,
      offset,
      mediaType: mediaType ?? null,
      catalogKeys: catalogKeys ?? null,
    };
    let report: LibraryBackfillReport;
    try {
      report = deps.backfill({
        dryRun,
        limit,
        offset,
        actor,
        runId,
        ...(mediaType === undefined ? {} : { mediaType }),
        ...(catalogKeys === undefined ? {} : { catalogKeys }),
      });
    } catch (error) {
      if (!dryRun) {
        deps.recordRefreshRun({
          id: runId,
          state: METADATA_REFRESH_RUN_STATE.failed,
          startedAt,
          finishedAt: deps.now(),
          scope,
          counts: {},
          report: {},
          reason: messageOf(error),
        });
      }
      throw error;
    }
    const counts = {
      scanned: report.scanned,
      matched: report.matched,
      wouldCreate: report.wouldCreate,
      created: report.created,
      skipped: report.skipped,
    };
    if (!dryRun) {
      deps.recordRefreshRun({
        id: runId,
        state: METADATA_REFRESH_RUN_STATE.done,
        startedAt,
        finishedAt: deps.now(),
        scope,
        counts,
        report: {
          items: report.items,
          complete: report.complete,
          nextOffset: report.nextOffset,
        },
        reason: null,
      });
      appendEvent({
        type: EVENT_TYPE.libraryBackfillCompleted,
        actor,
        at: deps.now(),
        payload: { runId, ...counts, complete: report.complete, nextOffset: report.nextOffset },
      });
    }
    send(response, 200, { runId: dryRun ? null : runId, ...report });
    return true;
  }

  if (await handleLibraryCatalogMusic(request, response, url, path, method, deps, actor)) return true;

  const policy = /^\/api\/library\/policy\/([^/]+)$/.exec(path);
  if (policy !== null) {
    if (!requireMethod(request, response, ["PATCH", "POST"])) return true;
    const catalogKey = catalogKeyParam(policy[1]);
    const current = deps.policy(catalogKey);
    const page = queryCatalog(deps, { catalogKey, limit: 1, offset: 0, sort: "recent" });
    const title = page.titles[0];
    if (current === null && title === undefined) {
      throw new HttpError(404, "catalog title not found");
    }
    const identity =
      current ??
      (title as CatalogTitle);
    const body = await readJson(request);
    const dryRun = isRecord(body) && body.dryRun === true;
    let update;
    try {
      update = validatePolicyUpdate(body);
    } catch (error) {
      if (error instanceof PolicyRequestError) throw new HttpError(400, error.message);
      throw error;
    }
    if (
      update.tracking !== undefined &&
      !trackingAllowedForMedia(identity.mediaType, update.tracking)
    ) {
      throw new HttpError(
        400,
        "forward tracking is only for TV series; use all to backfill a missing movie or music title",
      );
    }
    const at = deps.now();
    const next = applyPolicyUpdate(
      current,
      {
        catalogKey: identity.catalogKey,
        mediaType: identity.mediaType,
        subjectKind: identity.subjectKind,
        subjectId: identity.subjectId,
      },
      update,
      actor,
      at,
    );
    if (dryRun) {
      send(response, 200, { policy: next, before: current, dryRun: true });
      return true;
    }
    const written = deps.writePolicy(next);
    appendEvent({
      type: LIBRARY_POLICY_CHANGED_EVENT,
      actor,
      at,
      mediaType: written.mediaType,
      subjectKind: written.subjectKind,
      subjectId: written.subjectId,
      payload: { before: current, after: written },
    });
    send(response, 200, { policy: written, before: current, dryRun: false });
    return true;
  }

  return false;
}
