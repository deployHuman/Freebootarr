/**
 * The setup wizard's filesystem routes: reachable roots, one folder listing,
 * storage suggestions and the root preflight.
 *
 * A router module like `setup.ts`: `handleSetupRootsRoutes` returns true when it
 * handled the request and false otherwise, so `setup.ts` dispatches to it in
 * place of growing another branch.
 */

import { realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import {
  MEDIA_LEAF,
  MEDIA_TYPES,
  effectiveSettings,
  holdForeground,
  readOnlySentence as readOnlySentenceOf,
  describeFsPath,
  listFolder,
  listFsRoots,
  listMountTargets,
  mediaSettingKey,
  mountOf,
  suggestStorageRoots,
  type MediaType,
  type StoragePurpose,
} from "@freebootarr/core";
import {
  booleanParam,
  HttpError,
  isRecord,
  objectBody,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import type { SetupRouteDeps } from "./setup-route-deps.js";
import { configuredFolderOf } from "./setup-client-paths.js";
import { unreadableSentence } from "./setup-report.js";

interface RootCandidate {
  readonly key: string;
  readonly path: string;
}

/**
 * A note that rides beside a passing preflight. Two shapes, one list:
 * `separate-mounts` is a hardlink pessimism, `read-only` is a permission the
 * library can live with. Neither changes `ok`.
 */
interface RootWarning extends RootCandidate {
  readonly code: "separate-mounts" | "read-only";
  readonly downloadMount?: string;
  readonly libraryMount?: string;
  readonly reason: string;
}

interface RootMountWarning extends RootWarning {
  readonly code: "separate-mounts";
  readonly downloadMount: string;
  readonly libraryMount: string;
}

/** Parse supplied shared and scoped paths without writing settings. */
function rootCandidateOf(raw: unknown): RootCandidate[] {
  const body = objectBody(raw, "body must be an object with candidate roots");
  const out: RootCandidate[] = [];
  for (const [field, key] of [
    ["downloadRoot", "import.download_root"],
    ["libraryRoot", "import.library_root"],
  ] as const) {
    const value = body[field];
    if (typeof value === "string" && value.trim().length > 0) {
      out.push({ key, path: value.trim() });
    }
  }
  if (body.mediaRoots !== undefined) {
    if (!isRecord(body.mediaRoots)) throw new HttpError(400, "mediaRoots must be an object");
    for (const [type, value] of Object.entries(body.mediaRoots)) {
      if (!MEDIA_TYPES.some((known) => known === type) || typeof value !== "string") {
        throw new HttpError(400, "mediaRoots must map music, movie or tv to a path");
      }
      if (value.trim().length > 0) {
        out.push({
          key: mediaSettingKey(type as MediaType, MEDIA_LEAF.libraryRootLeaf),
          path: value.trim(),
        });
      }
    }
  }
  if (out.length === 0) {
    throw new HttpError(400, "name at least one downloadRoot, libraryRoot or media root");
  }
  return out;
}

/** Bind mounts can share one device and still refuse a hardlink. */
async function importMountWarnings(roots: readonly RootCandidate[]): Promise<RootMountWarning[]> {
  const download = roots.find((root) => root.key === "import.download_root");
  if (download === undefined || roots.length < 2) return [];

  const targets = await listMountTargets();
  const resolveMount = (path: string) =>
    realpath(resolve(path)).then((resolved) => mountOf(resolved, targets), () => null);
  const downloadMount = await resolveMount(download.path);
  if (downloadMount === null) return [];

  const warnings: RootMountWarning[] = [];
  for (const root of roots) {
    if (root === download) continue;
    const libraryMount = await resolveMount(root.path);
    if (libraryMount === null || libraryMount === downloadMount) continue;
    warnings.push({
      key: root.key,
      path: root.path,
      code: "separate-mounts",
      downloadMount,
      libraryMount,
      reason: `The download and library folders are on separate mounts ("${downloadMount}" and "${libraryMount}"). ` +
        "Imports will copy files instead of hardlinking them. Put both folders under one mount to allow hardlinks.",
    });
  }
  return warnings;
}

export async function handleSetupRootsRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: SetupRouteDeps,
): Promise<boolean> {
  if (path === "/api/setup/roots") {
    // What this process can reach, and whether a write there survives the
    // container. A read: the wizard renders pickers from it instead of asking a
    // person to type a path that probably is not mounted.
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { roots: await listFsRoots() });
    return true;
  }

  if (path === "/api/setup/folders") {
    // One level of one directory, so the folders step pages through a share
    // instead of asking for a path to be typed. The listing is time-bounded on
    // its own, because a mount whose server went away would otherwise hold the
    // page open for minutes; a bad path is a `RangeError` the app turns into a
    // 400 with its sentence.
    if (!requireMethod(request, response, ["GET"])) return true;
    const wanted = queryValue(url, "path")?.trim();
    const search = queryValue(url, "query")?.trim();
    const showSystem = booleanParam(url, "showSystem");
    const configured = configuredFolderOf(deps.state.roots());
    // The bounds are resolved here, where settings live: `listFolder` is a pure
    // directory reader and must not open the database to find out how long it
    // may wait. Passing them also makes the two a person can edit — the timeout
    // and the row cap — the numbers that actually apply.
    const setupSettings = effectiveSettings().setup;
    // A person is waiting on this page, and a scan of the same share is not:
    // hold the gate so the scan's next read waits for this listing instead of
    // queueing it behind an album. Bounded by the caller's own timeout.
    const release = holdForeground();
    const listing = await (deps.folders ?? listFolder)({
      ...(wanted === undefined || wanted.length === 0 ? {} : { path: wanted }),
      ...(search === undefined || search.length === 0 ? {} : { query: search }),
      ...(showSystem === undefined ? {} : { showSystem }),
      ...(configured === undefined ? {} : { configured }),
      timeoutMs: setupSettings.folder_timeout_ms,
      maxEntries: setupSettings.folder_max_entries,
    }).finally(release);
    send(response, 200, { listing });
    return true;
  }

  if (path === "/api/setup/storage/suggestions") {
    // Which mounted share looks like which library. A read with the same cost
    // contract as `/api/setup/roots`: no consent, no scan, no write, no network.
    if (!requireMethod(request, response, ["GET"])) return true;
    const release = holdForeground();
    const found = await (deps.storageRoots ?? listFsRoots)().finally(release);
    const roots = deps.state.roots();
    // An explicit per-media root is a decision, so its purpose is not asked
    // about again; the shared `import.library_root` is only a default and
    // arrives here as every type's fallback, so a value equal to it is not
    // treated as configured — offering a better per-type path is the point.
    const libraryRoot = roots.libraryRoot.trim();
    const downloadRoot = roots.downloadRoot.trim();
    const configured: Partial<Record<StoragePurpose, string>> = {
      ...(downloadRoot.length > 0 ? { download: downloadRoot } : {}),
    };
    for (const type of MEDIA_TYPES) {
      const explicit = roots.mediaRoots?.[type]?.trim();
      if (explicit !== undefined && explicit.length > 0 && explicit !== libraryRoot) {
        configured[type] = explicit;
      }
    }
    const suggestions = suggestStorageRoots(found, { configured }).filter(
      (suggestion) => configured[suggestion.purpose] === undefined,
    );
    send(response, 200, { suggestions });
    return true;
  }

  if (path === "/api/setup/verify") {
    // A **preflight**, not a settings write: the two roots are checked against the
    // real filesystem before anything is saved, so a typo or an unmounted volume
    // is a refusal the person sees rather than a first import that half-runs.
    //
    // It is a POST because it carries both candidate paths, and it is separate
    // from `PATCH /api/settings` because a settings write should never touch the
    // disk — the check is an action a client chooses to take first.
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const wanted = rootCandidateOf(body);
    const checks = await Promise.all(
      wanted.map(async (entry) => ({
        key: entry.key,
        path: entry.path,
        ...(await describeFsPath(entry.path, { probe: true })),
      })),
    );
    // A path that does not exist, is not a directory, or cannot be written and
    // read back is a hard failure. An ephemeral one is not: it works now and the
    // warning is the wizard's job, because refusing it would block a person whose
    // mount is one `compose up` away.
    // Reading is the bar: scanning and adopting a library need nothing more, so
    // a read-only library root is a working root. Every write the product has is
    // a separate, deliberate step (organise, tag repair) that refuses on its own.
    const blocking = checks.filter(
      (check) =>
        !check.exists ||
        !check.directory ||
        !check.readable ||
        (check.probe !== undefined && !check.probe.ok),
    );
    const warnings: RootWarning[] = await importMountWarnings(
      checks.filter((check) => !blocking.includes(check)),
    );
    // A writable root is not required, but a person deserves to know which of
    // their roots will refuse organise and tag repair later.
    for (const check of checks) {
      if (blocking.includes(check) || check.writable) continue;
      warnings.push({
        key: check.key,
        path: check.path,
        code: "read-only",
        // One wording for one fact: organise refuses on the same sentence.
        reason: readOnlySentenceOf(check),
      });
    }
    send(response, 200, {
      ok: blocking.length === 0,
      roots: checks,
      problems: blocking.map((check) => ({
        key: check.key,
        path: check.path,
        reason: !check.exists
          ? "does not exist inside this server, so nothing could be placed or read"
          : !check.directory
            ? "is not a directory"
            : !check.readable
              ? unreadableSentence(check)
              : (check.probe?.reason ?? "write probe failed"),
        detail: check.probe?.detail ?? null,
      })),
      warnings,
    });
    return true;
  }

  return false;
}
