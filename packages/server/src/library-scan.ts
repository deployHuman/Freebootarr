/**
 * Library scan routes: start a bounded look, read its preview, cancel it.
 *
 * These are declared before `handleLibrary`, because `/api/library/scans` is
 * not an entry id and the entry router would otherwise try to parse `scans` as
 * one. The router owns no database statement: it parses the URL and body, calls
 * the core scan module and maps its own errors to HTTP, exactly as every other
 * router does.
 *
 * `POST /api/library/scan` returns 202 with the run id immediately. A library
 * can be 200k files and a request must not hold a connection for that walk; a
 * caller reads the preview from `GET /api/library/scans/:id` while it fills.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ACOUSTID_KEY_ENV,
  CONFIG,
  LibraryScanBusyError,
  SCAN_STATE,
  LibraryScanRequestError,
  cancelLibraryScan,
  createFingerprintProvider,
  createLidarrIdentitySource,
  effectiveSettings,
  getLibraryScan,
  getLibraryScanPage,
  isMediaType,
  listLibraryScans,
  pauseWhileForeground,
  startLibraryScan,
  type LibraryScan,
  type LibraryScanDeps as CoreLibraryScanDeps,
  type LibraryScanList,
  type LibraryScanPage,
  type LibraryScanQuery,
  type LibraryScanRequest,
  type MediaType,
  type MetadataProvider,
  type ScanAction,
  type ScanConfidence,
  type ScanRootInput,
} from "@freebootarr/core";
import { toError } from "./failure-http.js";
import {
  HttpError,
  integerParam,
  isRecord,
  mediaTypeParam,
  objectBody,
  queryValue,
  readJson,
  requireMediaType,
  requireMethod,
  send,
} from "./http.js";

export interface LibraryScanDeps {
  start(request?: LibraryScanRequest): Promise<LibraryScan>;
  get(id: string): LibraryScan | null;
  page(id: string, query: LibraryScanQuery): LibraryScanPage | null;
  list(options: { limit?: number; offset?: number }): LibraryScanList;
  cancel(id: string): boolean;
  /** Import every matched row from an existing preview, for a recovery click. */
  importScan?: (id: string) => Promise<unknown>;
}

export interface DefaultLibraryScanOptions {
  /** The follow-up that turns a completed walk into a library. */
  onFinished?: CoreLibraryScanDeps["onFinished"];
  /** The explicit import used by a scan that finished before this feature existed. */
  onImport?: LibraryScanDeps["importScan"];
}

/**
 * The process composition: the scan uses the same MusicBrainz adapter the
 * metadata routes use, so its rung 4 spends the one throttle and cache the
 * product already has. The provider may be a getter, and is resolved when a run
 * starts rather than captured here: a key pasted after startup must work without
 * a restart. A missing provider is not a failure; the scan records rung 4 as
 * unavailable and still runs rungs 1–3.
 */
export function defaultLibraryScanDeps(
  provider: MetadataProvider | undefined | (() => MetadataProvider | undefined),
  options: DefaultLibraryScanOptions = {},
): LibraryScanDeps {
  const resolveProvider = (): MetadataProvider | undefined =>
    typeof provider === "function" ? provider() : provider;

  function fingerprintProvider() {
    const settings = effectiveSettings();
    // Stored, non-blank setting first; the environment is the fallback for a
    // host that cannot use Setup. Never read a masked value back as a key.
    const storedKey = settings.lookups.acoustid_api_key.trim();
    const envKey = process.env[ACOUSTID_KEY_ENV]?.trim() ?? "";
    const apiKey = storedKey.length > 0 ? storedKey : envKey.length > 0 ? envKey : null;
    const metadataProvider = resolveProvider();
    return createFingerprintProvider({
      command: settings.library.fingerprint_command,
      apiKey,
      timeoutMs: settings.library.fingerprint_timeout_ms,
      maxPerGroup: settings.library.fingerprint_max_per_group,
      minScore: settings.library.acoustid_min_score,
      intervalMs: CONFIG.library.acoustidIntervalMs.default,
      cacheDays: settings.library.fingerprint_cache_days,
      ...(metadataProvider === undefined
        ? {}
        : {
            recordingReleases: async (recordingId: string) => {
              const entity = await metadataProvider.lookup(
                { provider: metadataProvider.id, providerId: recordingId, kind: "recording" },
                ["releases"],
              );
              if (entity.kind !== "recording" || !isRecord(entity.raw)) return [];
              const releases = entity.raw.releases;
              if (!Array.isArray(releases)) return [];
              return releases
                .filter(
                  (release): release is { id: string; title: string } =>
                    isRecord(release) &&
                    typeof release.id === "string" &&
                    typeof release.title === "string",
                )
                .map((release) => ({ id: release.id, title: release.title }));
            },
          }),
    });
  }

  function identitySource() {
    const settings = effectiveSettings();
    const baseUrl = settings.library.lidarr_url.trim();
    const apiKey = settings.library.lidarr_api_key.trim();
    // Lidarr is an import source only: a running app is read over its API and
    // its database is never opened. No URL and key means the scan runs its own
    // identification ladder.
    if (baseUrl.length > 0 && apiKey.length > 0) {
      return createLidarrIdentitySource({
        baseUrl,
        apiKey,
        concurrency: settings.library.lidarr_concurrency,
        maxArtists: settings.library.lidarr_max_artists,
        timeoutMs: CONFIG.arrImport.timeoutMs.default,
      });
    }
    return undefined;
  }

  return {
    // Built per run, not per process: a settings change is a restart for a
    // provider, but a scan is a person's next click and should see the new key.
    start: (request = {}) => {
      const identity = identitySource();
      // Resolved per run: a provider added after startup is still used.
      const metadata = resolveProvider();
      // Resolved once per run: `pause` is called once per file, and reading a
      // setting opens the database.
      const resumeMs = effectiveSettings().library.foreground_resume_ms;
      return startLibraryScan(request, {
        ...(metadata === undefined ? {} : { metadata: { provider: metadata } }),
        fingerprint: fingerprintProvider(),
        ...(identity === undefined ? {} : { identitySource: identity }),
        // A scan yields between files to whatever a person is asking for. It is
        // a checkpoint, not a lock: reads already in flight finish. The bound is
        // resolved once here, not per file, because reading a setting opens the
        // database and this is called once per file in the library.
        pause: () => pauseWhileForeground(resumeMs),
        ...(options.onFinished === undefined ? {} : { onFinished: options.onFinished }),
      });
    },
    get: getLibraryScan,
    page: getLibraryScanPage,
    list: listLibraryScans,
    cancel: cancelLibraryScan,
    ...(options.onImport === undefined ? {} : { importScan: options.onImport }),
  };
}

function scanIdParam(raw: string | undefined): string {
  if (raw === undefined || raw.length === 0 || raw.length > 128) {
    throw new HttpError(400, "scan id is required");
  }
  return decodeURIComponent(raw);
}

function scanRequest(raw: unknown): LibraryScanRequest {
  if (raw === null || raw === undefined) return {};
  const body = objectBody(raw);
  let mediaTypes: MediaType[] | undefined;
  if (body.mediaTypes !== undefined) {
    if (!Array.isArray(body.mediaTypes) || body.mediaTypes.length === 0) {
      throw new HttpError(400, "mediaTypes must be a non-empty array");
    }
    mediaTypes = body.mediaTypes.map((value, index): MediaType =>
      requireMediaType(value, `mediaTypes[${index}]`),
    );
  }
  let roots: ScanRootInput[] | undefined;
  if (body.roots !== undefined) {
    if (!Array.isArray(body.roots) || body.roots.length === 0) {
      throw new HttpError(400, "roots must be a non-empty array");
    }
    roots = body.roots.map((root, index) => {
      if (!isRecord(root) || typeof root.path !== "string" || !isMediaType(root.mediaType)) {
        throw new HttpError(400, `roots[${index}] must be { path, mediaType }`);
      }
      return { path: root.path, mediaType: root.mediaType };
    });
  }
  let fingerprint: boolean | undefined;
  if (body.fingerprint !== undefined) {
    if (typeof body.fingerprint !== "boolean") {
      throw new HttpError(400, "fingerprint must be true or false");
    }
    fingerprint = body.fingerprint;
  }
  let autoImport: boolean | undefined;
  if (body.autoImport !== undefined) {
    if (typeof body.autoImport !== "boolean") {
      throw new HttpError(400, "autoImport must be true or false");
    }
    autoImport = body.autoImport;
  }
  return {
    ...(mediaTypes === undefined ? {} : { mediaTypes }),
    ...(roots === undefined ? {} : { roots }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(autoImport === undefined ? {} : { autoImport }),
  };
}

function scanFailure(error: unknown): Error {
  if (error instanceof LibraryScanBusyError) {
    return new HttpError(409, error.message, { scanId: error.scanId });
  }
  if (error instanceof LibraryScanRequestError) {
    return new HttpError(400, error.message);
  }
  return toError(error);
}

function scanQuery(url: URL): LibraryScanQuery {
  const confidence = queryValue(url, "confidence");
  const action = queryValue(url, "action");
  let confidenceValue: ScanConfidence | undefined;
  if (confidence !== undefined) {
    if (confidence !== "confirmed" && confidence !== "possible" && confidence !== "unmatched") {
      throw new HttpError(400, "confidence must be confirmed, possible or unmatched");
    }
    confidenceValue = confidence;
  }
  let actionValue: ScanAction | undefined;
  if (action !== undefined) {
    if (action !== "adopt" && action !== "none") {
      throw new HttpError(400, "action must be adopt or none");
    }
    actionValue = action;
  }
  const mediaTypeValue = mediaTypeParam(url);
  const limit = integerParam(url, "limit");
  const offset = integerParam(url, "offset");
  if (limit !== undefined && limit < 1) throw new HttpError(400, "limit must be positive");
  if (offset !== undefined && offset < 0) throw new HttpError(400, "offset must not be negative");
  return {
    ...(confidenceValue === undefined ? {} : { confidence: confidenceValue }),
    ...(actionValue === undefined ? {} : { action: actionValue }),
    ...(mediaTypeValue === undefined ? {} : { mediaType: mediaTypeValue }),
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

function view(scan: LibraryScan): Record<string, unknown> {
  return {
    id: scan.id,
    state: scan.state,
    startedAt: scan.startedAt,
    finishedAt: scan.finishedAt,
    roots: scan.roots,
    mediaTypes: scan.mediaTypes,
    fingerprint: scan.fingerprint,
    warnings: scan.warnings,
    counts: scan.counts,
    reason: scan.reason,
  };
}

export async function handleLibraryScan(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: LibraryScanDeps,
): Promise<boolean> {
  if (path !== "/api/library/scan" && path !== "/api/library/scans" && !path.startsWith("/api/library/scans/")) {
    return false;
  }

  if (path === "/api/library/scan") {
    if (!requireMethod(request, response, ["POST"])) return true;
    let body: unknown = null;
    try {
      body = await readJson(request);
    } catch {
      body = null;
    }
    try {
      const scan = await deps.start(scanRequest(body));
      send(response, 202, { scan: view(scan) });
    } catch (error) {
      throw scanFailure(error);
    }
    return true;
  }

  if (path === "/api/library/scans") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const limit = integerParam(url, "limit");
    const offset = integerParam(url, "offset");
    const list = deps.list({
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    });
    send(response, 200, list);
    return true;
  }

  const importMatch = /^\/api\/library\/scans\/([^/]+)\/import$/.exec(path);
  if (importMatch !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = scanIdParam(importMatch[1]);
    const scan = deps.get(id);
    if (scan === null) throw new HttpError(404, "scan not found");
    if (scan.state === SCAN_STATE.running) {
      throw new HttpError(409, "the scan is still running; import after it finishes");
    }
    if (deps.importScan === undefined) {
      throw new HttpError(501, "this composition has no scan import");
    }
    const result = await deps.importScan(id);
    if (result === null) {
      throw new HttpError(409, "the scan has no importable rows");
    }
    send(response, 200, result);
    return true;
  }

  const cancelMatch = /^\/api\/library\/scans\/([^/]+)\/cancel$/.exec(path);
  if (cancelMatch !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = scanIdParam(cancelMatch[1]);
    const cancelled = deps.cancel(id);
    const scan = deps.get(id);
    if (scan === null) throw new HttpError(404, "scan not found");
    send(response, cancelled ? 200 : 409, { cancelled, scan: view(scan) });
    return true;
  }

  const detail = /^\/api\/library\/scans\/([^/]+)$/.exec(path);
  if (detail !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const id = scanIdParam(detail[1]);
    const page = deps.page(id, scanQuery(url));
    if (page === null) throw new HttpError(404, "scan not found");
    send(response, 200, page);
    return true;
  }

  return false;
}
