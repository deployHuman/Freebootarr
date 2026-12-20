import type { DatabaseSync } from "../../db.js";
import type { ImportPlan, ImportResult } from "../../import/types.js";
import { tryParseJsonObject } from "../../json.js";
import { PersistNotFoundError } from "../errors.js";
import { isPlacedAs } from "./plan.js";
import {
  isImportFileState,
  isImportSource,
  isImportState,
  type ImportFileRecord,
  type ImportRecord,
} from "./types.js";

export interface ImportRow {
  id: string;
  grab_id: string | null;
  source: string;
  decision_id: number | null;
  state: string;
  target_root: string;
  planned_json: string;
  result_json: string | null;
  reason: string | null;
  reason_code: string | null;
  created_at: number;
  updated_at: number;
}

interface FileRow {
  import_id: string;
  source_path: string;
  target_path: string;
  size_bytes: number | null;
  placed_as: string | null;
  state: string;
  error: string | null;
}

export const IMPORT_COLUMNS =
  "id, grab_id, source, decision_id, state, target_root, planned_json, result_json, " +
  "reason, reason_code, created_at, updated_at";

export function importFromRow(row: ImportRow): ImportRecord {
  if (!isImportState(row.state)) {
    throw new Error(`imports row ${row.id} has an unknown state: ${row.state}`);
  }
  if (!isImportSource(row.source)) {
    throw new Error(`imports row ${row.id} has an unknown source: ${row.source}`);
  }
  const planned = tryParseJsonObject(row.planned_json);
  if (!planned.ok) {
    throw new Error(`imports row ${row.id} has invalid planned_json`);
  }
  let result: ImportResult | null = null;
  if (row.result_json !== null) {
    const parsedResult = tryParseJsonObject(row.result_json);
    if (!parsedResult.ok) {
      throw new Error(`imports row ${row.id} has invalid result_json`);
    }
    result = parsedResult.value as unknown as ImportResult;
  }
  return {
    id: row.id,
    grabId: row.grab_id === null ? null : row.grab_id,
    source: row.source,
    decisionId: row.decision_id === null ? null : Number(row.decision_id),
    state: row.state,
    targetRoot: row.target_root,
    plan: planned.value as unknown as ImportPlan,
    result,
    reason: row.reason,
    reasonCode: row.reason_code,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function fileFromRow(row: FileRow): ImportFileRecord {
  if (!isImportFileState(row.state)) {
    throw new Error(
      `import_files row ${row.import_id}/${row.target_path} has an unknown state: ${row.state}`,
    );
  }
  if (row.placed_as !== null && !isPlacedAs(row.placed_as)) {
    throw new Error(
      `import_files row ${row.import_id}/${row.target_path} has an unknown placed_as: ${row.placed_as}`,
    );
  }
  return {
    importId: row.import_id,
    sourcePath: row.source_path,
    targetPath: row.target_path,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    placedAs: row.placed_as,
    state: row.state,
    error: row.error,
  };
}

export function readImportRow(database: DatabaseSync, id: string): ImportRow | null {
  const row = database.prepare(`SELECT ${IMPORT_COLUMNS} FROM imports WHERE id = ?`).get(id) as
    | ImportRow
    | undefined;
  return row === undefined ? null : row;
}

export function readFileRows(database: DatabaseSync, importId: string): FileRow[] {
  return database
    .prepare(
      `SELECT import_id, source_path, target_path, size_bytes, placed_as, state, error
       FROM import_files WHERE import_id = ? ORDER BY target_path`,
    )
    .all(importId) as unknown as FileRow[];
}

export function requireImport(database: DatabaseSync, id: string): ImportRow {
  const row = readImportRow(database, id);
  if (row === null) throw new PersistNotFoundError("import", id);
  return row;
}
