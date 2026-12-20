/**
 * The `.held` directory: what is in it, and what a sweep would do.
 *
 * A replacement import never deletes the copy it replaces — it moves it under
 * `<libraryRoot>/.held/`, and `sweepHeldCopies` prunes a hold once it is older
 * than `recovery.retention_days` **and** the library file it belongs to still
 * exists. Until this route existed that sweep ran only as a side effect of the
 * import poll job: an operator could not see what was held, could not ask what a
 * sweep would remove, and had no way to run one. A capability nobody can call is
 * indistinguishable from one that does not exist, and a retention policy nobody
 * can inspect is a policy that deletes something surprising.
 *
 * Two routes, and the write is the safe one:
 *
 * - `GET /api/import/held` lists the holds, the effective retention and whether
 *   retention is disabled.
 * - `POST /api/import/held/sweep` **defaults to a dry run**. `{"apply": true}` is
 *   the only thing that unlinks, which is the repository rule for anything that
 *   touches files: show intent first, act second.
 *
 * The engine's own rules are the ones enforced — `only-copy` is never pruned, a
 * hold that resolves outside the root is refused, and `0` days disables the
 * sweep entirely. This module adds reachability, never a second policy.
 *
 * A router module like `media.ts`: `handleHeld` returns true when it handled the
 * request and false otherwise. The filesystem and the settings reader are
 * injected, so the spec drives every reason without touching a real library.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  effectiveSettings,
  heldCopies,
  heldRetentionDays,
  libraryRoots,
  sweepHeldCopies,
  type HeldCopy,
  type HeldSweepResult,
} from "@freebootarr/core";
import { HttpError, objectBody, readJson, requireMethod, send } from "./http.js";

const HELD_PATH = "/api/import/held";
const SWEEP_PATH = "/api/import/held/sweep";

/** What the route reads. Every method is injected, so no spec needs a library. */
export interface HeldState {
  /** The configured retention in days; `0` means retention is off. */
  retentionDays(): number;
  /** Every hold under the root, read-only. */
  copies(libraryRoot: string): Promise<readonly HeldCopy[]>;
  /** Classify, and remove only when `apply` is true. */
  sweep(
    libraryRoot: string,
    options: { apply: boolean; retentionDays: number },
  ): Promise<HeldSweepResult>;
}

export interface HeldDeps {
  readonly state: HeldState;
  /**
   * The library root to inspect when the request does not name one.
   *
   * A sweep is inherently about one library, and the root is a placement
   * argument today (`POST /api/import` takes it per request), so the route takes
   * it the same way. `undefined` means the caller did not supply a fallback and
   * the request must name the root.
   */
  readonly libraryRoot?: () => string | undefined;
  readonly configuredRoots?: () => readonly string[];
}

export interface HeldReport {
  readonly libraryRoot: string;
  readonly retentionDays: number;
  /** True when retention is off, so nothing is ever pruned. */
  readonly disabled: boolean;
  readonly holds: readonly HeldCopy[];
  readonly count: number;
  /**
   * What the holds add up to. Bytes are the hold's own size, not what deleting
   * them would recover — two holds of one file are both counted, because that is
   * what is on disk.
   */
  readonly bytes: number;
}

export function defaultHeldDeps(): HeldDeps {
  return {
    libraryRoot: () => {
      const settings = effectiveSettings();
      const shared = settings.import.library_root.trim();
      if (shared.length > 0) return shared;
      const roots = new Set(Object.values(libraryRoots(settings)).filter(Boolean));
      return roots.size === 1 ? roots.values().next().value : undefined;
    },
    configuredRoots: () => {
      const settings = effectiveSettings();
      return [settings.import.library_root.trim(), ...Object.values(libraryRoots(settings))].filter(Boolean);
    },
    state: {
      retentionDays: () => heldRetentionDays(effectiveSettings()),
      copies: (libraryRoot) => heldCopies(libraryRoot),
      sweep: (libraryRoot, options) => sweepHeldCopies(libraryRoot, options),
    },
  };
}

/** Pure, so the report shape is testable without a filesystem. */
export function heldReport(libraryRoot: string, retentionDays: number, holds: readonly HeldCopy[]): HeldReport {
  const days = Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : 0;
  return {
    libraryRoot,
    retentionDays: days,
    disabled: days === 0,
    holds,
    count: holds.length,
    bytes: holds.reduce((total, hold) => total + hold.sizeBytes, 0),
  };
}

/**
 * The root to work on: the query string wins over the fallback, and neither is
 * guessed. A route that invented a library root would sweep a directory the
 * caller never named.
 */
function rootFor(url: URL, deps: HeldDeps, body?: Record<string, unknown>): string {
  const fromQuery = url.searchParams.get("libraryRoot");
  const fromBody = typeof body?.libraryRoot === "string" ? body.libraryRoot : undefined;
  const root = fromBody ?? fromQuery ?? deps.libraryRoot?.();
  if (root === undefined || root.trim().length === 0) {
    throw new HttpError(400, "libraryRoot is required: name the library whose .held directory to inspect");
  }
  const configured = deps.configuredRoots?.() ?? [];
  if (configured.length > 0 && (!path.isAbsolute(root) ||
    !configured.some((candidate) => path.resolve(candidate) === path.resolve(root)))) {
    throw new HttpError(400, "libraryRoot does not name a configured library");
  }
  return root;
}

export async function handleHeld(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: HeldDeps = defaultHeldDeps(),
): Promise<boolean> {
  if (path !== HELD_PATH && path !== SWEEP_PATH) return false;

  if (path === HELD_PATH) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const libraryRoot = rootFor(url, deps);
    const retentionDays = deps.state.retentionDays();
    const holds = await deps.state.copies(libraryRoot);
    send(response, 200, heldReport(libraryRoot, retentionDays, holds));
    return true;
  }

  if (!requireMethod(request, response, ["POST"])) return true;
  const body = objectBody(await readJson(request));
  if (body.apply !== undefined && typeof body.apply !== "boolean") {
    throw new HttpError(400, "apply must be a boolean");
  }

  const libraryRoot = rootFor(url, deps, body);
  return await finishSweep(request, response, url, method, body, libraryRoot, deps);
}

/**
 * Split out only so the two `requireMethod` guards above stay readable; the
 * sweep itself is three lines of policy that belong to `held.ts`, not to a route.
 */
async function finishSweep(
  _request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  _method: string,
  body: Record<string, unknown>,
  libraryRoot: string,
  deps: HeldDeps,
): Promise<true> {
  const apply = body.apply === true;
  const retentionDays = deps.state.retentionDays();
  const result = await deps.state.sweep(libraryRoot, { apply, retentionDays });
  send(response, 200, { libraryRoot, retentionDays, ...result });
  return true;
}
