import { randomUUID } from "node:crypto";

import { failInterruptedScans, finishScan, insertScan } from "../../persist/library-scan.js";
import { SCAN_STATE, type LibraryScan, type LibraryScanRequest } from "../scan-types.js";
import { nowIso, type LibraryScanDeps } from "./deps.js";
import { prepare, type PreparedScan } from "./discovery.js";
import { LibraryScanBusyError } from "./errors.js";
import { execute, notifyFinished } from "./execute.js";
import { getLibraryScan } from "./read.js";

const active = new Map<string, AbortController>();

/**
 * Run a scan to completion. A test uses this; the route uses `startLibraryScan`
 * so a request does not wait for a 200k-file walk.
 */
export async function runLibraryScan(
  request: LibraryScanRequest = {},
  deps: LibraryScanDeps = {},
): Promise<LibraryScan> {
  const prepared = await prepare(request, deps);
  const scanId = randomUUID();
  const controller = new AbortController();
  insertScan({
    id: scanId,
    startedAt: nowIso(deps),
    roots: prepared.roots,
    mediaTypes: prepared.mediaTypes,
    fingerprint: prepared.fingerprint,
  });
  active.set(scanId, controller);
  if (deps.signal !== undefined) {
    if (deps.signal.aborted) controller.abort();
    else deps.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  try {
    await execute(scanId, prepared, deps, controller.signal);
  } finally {
    active.delete(scanId);
  }
  await notifyFinished(scanId, request, deps);
  const scan = getLibraryScan(scanId);
  if (scan === null) throw new Error(`scan ${scanId} disappeared`);
  return scan;
}

/**
 * Start a scan and return immediately. The row is inserted before the walk so
 * the preview has an id to show while it is still filling.
 */
export async function startLibraryScan(
  request: LibraryScanRequest = {},
  deps: LibraryScanDeps = {},
): Promise<LibraryScan> {
  if (active.size > 0) {
    const [scanId] = active.keys();
    throw new LibraryScanBusyError(scanId ?? "unknown");
  }
  // The slot is taken **before** the first await.
  //
  // `prepare` reads the roots and is asynchronous, so two requests arriving
  // together both passed the guard above, both walked the library — the exact
  // I/O the guard exists to prevent — and the second one's interrupted-scan
  // repair rewrote the first one's live row as `failed` mid-walk. A UI
  // double-click and a second tab are enough.
  const scanId = randomUUID();
  const controller = new AbortController();
  active.set(scanId, controller);
  let prepared: PreparedScan;
  let scan: LibraryScan | null;
  try {
    prepared = await prepare(request, deps);
    failInterruptedScans({
      finishedAt: nowIso(deps),
      reason: "interrupted: the process stopped before this scan finished",
      // This scan is ours and has not been inserted yet; anything else saying
      // `running` in this moment belongs to a process that is gone.
      activeIds: [...active.keys()],
    });
    if (deps.signal !== undefined) {
      if (deps.signal.aborted) controller.abort();
      else deps.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    insertScan({
      id: scanId,
      startedAt: nowIso(deps),
      roots: prepared.roots,
      mediaTypes: prepared.mediaTypes,
      fingerprint: prepared.fingerprint,
    });
    scan = getLibraryScan(scanId);
    if (scan === null) throw new Error(`scan ${scanId} disappeared after its insert`);
  } catch (error) {
    // The slot is released here, not only around `prepare`: a refused insert
    // (a full disk, a lock held past `busy_timeout`) would otherwise leave a
    // controller in `active` that no code path removes, and every later start
    // would answer 409 "already running" about a scan with no row.
    active.delete(scanId);
    throw error;
  }
  void execute(scanId, prepared, deps, controller.signal).finally(() => {
    active.delete(scanId);
    void notifyFinished(scanId, request, deps);
  });
  return scan;
}

/**
 * Close scans that no live process is walking.
 *
 * A scan row is `running` until something finishes it. A restart therefore
 * leaves one claiming to run for ever — the page shows a progress count that
 * never moves, and a person reasonably concludes the scan is stuck rather than
 * gone. `startLibraryScan` already repairs this before it inserts a new row, but
 * that only helps the *next* scan; this is called at process start so the state
 * is honest the moment the service is up.
 *
 * Ownerless is the whole test: `active` is this process's map, and at start it
 * is empty, so every `running` row belongs to a process that is gone.
 */
export function recoverInterruptedScans(deps: LibraryScanDeps = {}): number {
  return failInterruptedScans({
    finishedAt: nowIso(deps),
    reason: "interrupted: the process stopped before this scan finished",
    activeIds: [...active.keys()],
  });
}

export function cancelLibraryScan(scanId: string, deps: LibraryScanDeps = {}): boolean {
  const controller = active.get(scanId);
  if (controller === undefined) return false;
  controller.abort();
  const scan = getLibraryScan(scanId);
  if (scan !== null && scan.state === SCAN_STATE.running) {
    finishScan({
      id: scanId,
      state: SCAN_STATE.cancelled,
      finishedAt: nowIso(deps),
      warnings: scan.warnings,
      reason: "cancelled",
    });
  }
  return true;
}

/** Whether this process currently owns a walk for the scan. */
export function isScanActive(scanId: string): boolean {
  return active.has(scanId);
}
