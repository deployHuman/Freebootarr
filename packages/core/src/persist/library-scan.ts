/**
 * The scan tables' statements.
 *
 * A scan row is written when the walk starts and finished once; items are
 * written in one transaction when the walk ends. That order is deliberate: a
 * process that dies mid-scan leaves a `running` row, which the next reader can
 * name as interrupted, rather than a half-written preview that looks complete.
 *
 * The counts are an aggregate over the items, never a stored copy, so a page
 * filtered by confidence cannot disagree with the totals beside it. The list
 * bounds are `config.list`'s, shared with every other paged route.
 */

import { CONFIG } from "../config/index.js";
import { db, tx, type DatabaseSync } from "../db.js";
import { isMediaType } from "../domain.js";
import { isRecord, tryParseJson } from "../json.js";
import type {
  LibraryScan,
  LibraryScanItem,
  LibraryScanPage,
  LibraryScanQuery,
  ScanAction,
  ScanConfidence,
  ScanCounts,
  ScanFileIdentity,
  ScanFacts,
  ScanRoot,
  ScanRung,
  ScanState,
} from "../library/scan-types.js";
import {
  SCAN_ACTIONS,
  SCAN_CONFIDENCES,
  SCAN_RUNGS,
  SCAN_STATES,
} from "../library/scan-types.js";
import { chunksOf, sqlPlaceholders } from "./chunks.js";

export interface ScanRow {
  id: string;
  state: string;
  started_at: string;
  finished_at: string | null;
  roots_json: string;
  media_types_json: string;
  fingerprint: number;
  warnings_json: string;
  reason: string | null;
}

export interface ScanItemRow {
  id: number;
  scan_id: string;
  path: string;
  media_type: string;
  size_bytes: number;
  dev: number;
  ino: number;
  mtime_ms: number;
  rung: number | null;
  confidence: string;
  subject_kind: string | null;
  subject_id: string | null;
  subject_name: string | null;
  action: string;
  reason: string;
  facts_json: string;
}

export interface ScanInsert {
  readonly id: string;
  readonly startedAt: string;
  readonly roots: readonly ScanRoot[];
  readonly mediaTypes: readonly string[];
  readonly fingerprint: boolean;
}

export interface ScanItemInsert {
  readonly path: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly identity: ScanFileIdentity;
  readonly rung: ScanRung | null;
  readonly confidence: ScanConfidence;
  readonly subject: { readonly kind: string; readonly id: string; readonly name: string } | null;
  readonly action: ScanAction;
  readonly reason: string;
  readonly facts: ScanFacts;
}

const SCAN_COLUMNS =
  "id, state, started_at, finished_at, roots_json, media_types_json, fingerprint, " +
  "warnings_json, reason";

const ITEM_COLUMNS =
  "id, scan_id, path, media_type, size_bytes, dev, ino, mtime_ms, rung, confidence, " +
  "subject_kind, subject_id, subject_name, action, reason, facts_json";

export function insertScan(input: ScanInsert): ScanRow {
  db()
    .prepare(
      `INSERT INTO library_scans
         (id, state, started_at_ms, roots_json, media_types_json, fingerprint, warnings_json)
       VALUES (?, 'running', epoch_ms(?), ?, ?, ?, '[]')`,
    )
    .run(
      input.id,
      input.startedAt,
      JSON.stringify(input.roots),
      JSON.stringify(input.mediaTypes),
      input.fingerprint ? 1 : 0,
    );
  const row = selectScanRow(input.id);
  if (row === undefined) throw new Error(`scan ${input.id} is missing after its insert`);
  return row;
}

export function finishScan(input: {
  readonly id: string;
  readonly state: Exclude<ScanState, "running">;
  readonly finishedAt: string;
  readonly warnings: readonly string[];
  readonly reason: string | null;
}): ScanRow {
  db()
    .prepare(
      `UPDATE library_scans
          SET state = ?, finished_at_ms = epoch_ms(?), warnings_json = ?, reason = ?
        WHERE id = ?`,
    )
    .run(
      input.state,
      input.finishedAt,
      JSON.stringify(input.warnings),
      input.reason,
      input.id,
    );
  const row = selectScanRow(input.id);
  if (row === undefined) throw new Error(`scan ${input.id} disappeared while finishing`);
  return row;
}

export function insertScanItems(scanId: string, items: readonly ScanItemInsert[]): void {
  if (items.length === 0) return;
  tx((database: DatabaseSync) => {
    const statement = database.prepare(
      `INSERT INTO library_scan_items
         (scan_id, path, media_type, size_bytes, dev, ino, mtime_ns, rung, confidence,
          subject_kind, subject_id, subject_name, action, reason, facts_json)
       VALUES (?, ?, ?, ?, ?, ?, mtime_ns(?), ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (scan_id, path) DO NOTHING`,
    );
    for (const item of items) {
      statement.run(
        scanId,
        item.path,
        item.mediaType,
        item.sizeBytes,
        item.identity.dev,
        item.identity.ino,
        item.identity.mtimeMs,
        item.rung,
        item.confidence,
        item.subject?.kind ?? null,
        item.subject?.id ?? null,
        item.subject?.name ?? null,
        item.action,
        item.reason,
        JSON.stringify(item.facts),
      );
    }
  });
}

export function selectScanRow(id: string): ScanRow | undefined {
  return db()
    .prepare(`SELECT ${SCAN_COLUMNS} FROM library_scans WHERE id = ?`)
    .get(id) as unknown as ScanRow | undefined;
}

export function selectScanRows(limit: number, offset: number): ScanRow[] {
  return db()
    .prepare(
      `SELECT ${SCAN_COLUMNS} FROM library_scans ORDER BY started_at_ms DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as unknown as ScanRow[];
}

export function selectScanCount(): number {
  const row = db().prepare("SELECT COUNT(*) AS count FROM library_scans").get() as unknown as {
    count: number;
  };
  return Number(row.count);
}

/**
 * Close every `running` row the current process is not walking.
 *
 * A scan row is written before the walk and finished after it, so a process
 * that stopped in between leaves the only evidence it had. The next start
 * rewrites those rows as `failed`; the gap stays in the history instead of
 * being deleted, and the rewrite is idempotent.
 */
export function failInterruptedScans(input: {
  readonly finishedAt: string;
  readonly reason: string;
  readonly activeIds: readonly string[];
}): number {
  const active = input.activeIds;
  const placeholders = sqlPlaceholders(active.length);
  const where =
    active.length === 0 ? "state = 'running'" : `state = 'running' AND id NOT IN (${placeholders})`;
  const result = db()
    .prepare(
      `UPDATE library_scans SET state = 'failed', finished_at_ms = epoch_ms(?), reason = ? WHERE ${where}`,
    )
    .run(input.finishedAt, input.reason, ...active);
  return Number(result.changes);
}

export interface ScanFilter {
  readonly confidence?: ScanConfidence | undefined;
  readonly action?: ScanAction | undefined;
  readonly mediaType?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export function selectScanItemRows(scanId: string, filter: ScanFilter): ScanItemRow[] {
  const where = ["scan_id = ?"];
  const params: (string | number)[] = [scanId];
  if (filter.confidence !== undefined) {
    where.push("confidence = ?");
    params.push(filter.confidence);
  }
  if (filter.action !== undefined) {
    where.push("action = ?");
    params.push(filter.action);
  }
  if (filter.mediaType !== undefined) {
    where.push("media_type = ?");
    params.push(filter.mediaType);
  }
  params.push(filter.limit, filter.offset);
  return db()
    .prepare(
      `SELECT ${ITEM_COLUMNS} FROM library_scan_items
        WHERE ${where.join(" AND ")} ORDER BY id LIMIT ? OFFSET ?`,
    )
    .all(...params) as unknown as ScanItemRow[];
}

export function selectScanItemRowsById(
  scanId: string,
  ids: readonly number[],
): ScanItemRow[] {
  if (ids.length === 0) return [];
  // One statement per 500 ids. The routes cap a selection with
  // `import.bulkTargetLimit`, but that cap is a number in config rather than a
  // reason to trust the caller's array, and SQLite's variable ceiling is a
  // build flag we do not own. The merge sorts by id, so the answer is exactly
  // what the single `ORDER BY id` statement returned, whatever the chunk size.
  const rows: ScanItemRow[] = [];
  const seen = new Set<number>();
  for (const chunk of chunksOf(ids)) {
    const page = db()
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM library_scan_items
          WHERE scan_id = ? AND id IN (${sqlPlaceholders(chunk.length)}) ORDER BY id`,
      )
      .all(scanId, ...chunk) as unknown as ScanItemRow[];
    // One statement deduplicates repeated ids; separate statements do not, and
    // a caller that listed an id twice must still see it once.
    for (const row of page) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
  }
  return rows.sort((left, right) => left.id - right.id);
}

export function selectScanItemCount(scanId: string): number {
  const row = db()
    .prepare("SELECT COUNT(*) AS count FROM library_scan_items WHERE scan_id = ?")
    .get(scanId) as unknown as { count: number };
  return Number(row.count);
}

interface CountRow {
  total: number;
  confirmed: number;
  possible: number;
  unmatched: number;
  adopt: number;
  none: number;
  music: number;
  movie: number;
  tv: number;
}

export function selectScanCounts(scanId: string): ScanCounts {
  const row = db()
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN confidence = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
         SUM(CASE WHEN confidence = 'possible' THEN 1 ELSE 0 END) AS possible,
         SUM(CASE WHEN confidence = 'unmatched' THEN 1 ELSE 0 END) AS unmatched,
         SUM(CASE WHEN action = 'adopt' THEN 1 ELSE 0 END) AS adopt,
         SUM(CASE WHEN action = 'none' THEN 1 ELSE 0 END) AS none,
         SUM(CASE WHEN media_type = 'music' THEN 1 ELSE 0 END) AS music,
         SUM(CASE WHEN media_type = 'movie' THEN 1 ELSE 0 END) AS movie,
         SUM(CASE WHEN media_type = 'tv' THEN 1 ELSE 0 END) AS tv
       FROM library_scan_items WHERE scan_id = ?`,
    )
    .get(scanId) as unknown as CountRow;
  return {
    total: Number(row.total ?? 0),
    byConfidence: {
      confirmed: Number(row.confirmed ?? 0),
      possible: Number(row.possible ?? 0),
      unmatched: Number(row.unmatched ?? 0),
    },
    byAction: { adopt: Number(row.adopt ?? 0), none: Number(row.none ?? 0) },
    byMediaType: {
      music: Number(row.music ?? 0),
      movie: Number(row.movie ?? 0),
      tv: Number(row.tv ?? 0),
    },
  };
}

function arrayOfStrings(value: string, field: string): string[] {
  const parsed = tryParseJson(value);
  if (!parsed.ok) throw new Error(`${field} is not valid JSON`);
  if (!Array.isArray(parsed.value) || !parsed.value.every((entry) => typeof entry === "string")) {
    throw new Error(`${field} is not a string array`);
  }
  return parsed.value;
}

export function scanFromRow(row: ScanRow): LibraryScan {
  if (!(SCAN_STATES as readonly string[]).includes(row.state)) {
    throw new Error(`library_scans.state holds an unknown value: ${row.state}`);
  }
  const parsedRoots = tryParseJson(row.roots_json);
  if (!parsedRoots.ok) throw new Error("library_scans.roots_json is not valid JSON");
  if (!Array.isArray(parsedRoots.value)) {
    throw new Error("library_scans.roots_json is not an array");
  }
  const mediaTypes = arrayOfStrings(row.media_types_json, "library_scans.media_types_json");
  for (const type of mediaTypes) {
    if (!isMediaType(type)) throw new Error(`library_scans.media_types_json holds ${type}`);
  }
  return {
    id: row.id,
    state: row.state as ScanState,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    roots: parsedRoots.value as ScanRoot[],
    mediaTypes: mediaTypes.filter(isMediaType),
    fingerprint: row.fingerprint === 1,
    warnings: arrayOfStrings(row.warnings_json, "library_scans.warnings_json"),
    counts: selectScanCounts(row.id),
    reason: row.reason,
  };
}

function factsFromJson(value: string): ScanFacts {
  const parsed = tryParseJson(value);
  if (!parsed.ok) throw new Error("library_scan_items.facts_json is not valid JSON");
  if (!isRecord(parsed.value)) throw new Error("library_scan_items.facts_json is not an object");
  return parsed.value as unknown as ScanFacts;
}

export function scanItemFromRow(row: ScanItemRow): LibraryScanItem {
  if (!isMediaType(row.media_type)) {
    throw new Error(`library_scan_items.media_type holds ${row.media_type}`);
  }
  if (!(SCAN_CONFIDENCES as readonly string[]).includes(row.confidence)) {
    throw new Error(`library_scan_items.confidence holds ${row.confidence}`);
  }
  if (!(SCAN_ACTIONS as readonly string[]).includes(row.action)) {
    throw new Error(`library_scan_items.action holds ${row.action}`);
  }
  const rung = row.rung === null ? null : Number(row.rung);
  if (rung !== null && !(SCAN_RUNGS as readonly number[]).includes(rung)) {
    throw new Error(`library_scan_items.rung holds ${String(row.rung)}`);
  }
  return {
    id: Number(row.id),
    scanId: row.scan_id,
    path: row.path,
    mediaType: row.media_type,
    sizeBytes: Number(row.size_bytes),
    identity: {
      dev: Number(row.dev),
      ino: Number(row.ino),
      mtimeMs: Number(row.mtime_ms),
      sizeBytes: Number(row.size_bytes),
    },
    rung: rung as ScanRung | null,
    confidence: row.confidence as ScanConfidence,
    subject:
      row.subject_kind === null || row.subject_id === null || row.subject_name === null
        ? null
        : { kind: row.subject_kind, id: row.subject_id, name: row.subject_name },
    action: row.action as ScanAction,
    reason: row.reason,
    facts: factsFromJson(row.facts_json),
  };
}

export function scanPage(
  scan: LibraryScan,
  query: LibraryScanQuery,
): LibraryScanPage {
  const limit = Math.min(
    Math.max(Math.trunc(query.limit ?? CONFIG.list.defaultLimit.default), 1),
    CONFIG.list.maxLimit.default,
  );
  const offset = Math.max(Math.trunc(query.offset ?? 0), 0);
  const rows = selectScanItemRows(scan.id, {
    confidence: query.confidence,
    action: query.action,
    mediaType: query.mediaType,
    limit,
    offset,
  });
  return {
    scan,
    items: rows.map(scanItemFromRow),
    page: { limit, offset, returned: rows.length },
  };
}

/**
 * Every root path a recorded scan walked. Recovery uses this to find upgrade
 * holds under a scan-only root (one that was never saved as a library-root
 * setting), so a restored tag backup's displaced copy is not invisible.
 */
export function selectLibraryScanRootPaths(): string[] {
  const rows = db()
    .prepare("SELECT roots_json FROM library_scans")
    .all() as unknown as { roots_json: string }[];
  const roots = new Set<string>();
  for (const row of rows) {
    const parsed = tryParseJson(row.roots_json);
    if (!parsed.ok || !Array.isArray(parsed.value)) continue;
    for (const entry of parsed.value) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const realPath = typeof record.realPath === "string" ? record.realPath.trim() : "";
      const pathValue = typeof record.path === "string" ? record.path.trim() : "";
      const chosen = realPath.length > 0 ? realPath : pathValue;
      if (chosen.length > 0) roots.add(chosen);
    }
  }
  return [...roots];
}
