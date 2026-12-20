/**
 * Durable import phases: intent → placed → committed (or failed / refused).
 *
 * The importer plans, writes an intent here *before* any byte is placed, then
 * places and records what happened. The commit point is this store's
 * transaction, not the file copy: a placed file is not imported until the row
 * says so, and a crash between placement and commit leaves a `placed` import
 * that a later pass can settle.
 *
 * Single-writer only, for the same reason as `SqlGrabStore`: the process that
 * owns `db()` is the only one that may open the file.
 *
 * State machine:
 *
 *   placing ──markPlaced──▶ placed ──commit──▶ committed
 *      │                     │
 *      ├──markPlaced──▶ refused
 *      └──fail────────▶ failed ◀──fail── placed/refused
 *
 * `refused` means every file was refused and nothing was placed; it is not
 * committable. `failed` keeps its reason and every file row: a failure that
 * leaves no trace cannot be retried or explained. `committed` is final.
 *
 * A dry run is never recorded as placed. `markPlaced` refuses a result whose
 * `dryRun` flag is true, because the module's default is dry-run and a caller
 * that forgets `mode` must not turn a description into a claim.
 *
 * `recordImport` is the one recording path. The scheduled poll and the manual
 * `POST /api/import` apply both call it, so the two entry points cannot write
 * different rows for the same facts: plan, placements, decision link, source
 * and timestamps are recorded by this module, once. It also owns the answer the
 * route must report — a placement with no library row is a failure, not a
 * success — because a caller that had to remember to check would eventually
 * forget, and Sonarr's "files moved, no rows, command successful" is exactly
 * that bug (Sonarr/Sonarr#9385, #8900, #8647).
 */

import { db, tx } from "../../db.js";
import { getDecision, type Decision } from "../../decisions.js";
import { OUTCOME } from "../../domain.js";
import { messageOf } from "../../errors.js";
import type { ImportResult } from "../../import/types.js";
import { recordLibraryPlacements } from "../../library/index.js";
import type { LibraryRecording } from "../../library/types.js";
import { chunksOf, sqlPlaceholders } from "../chunks.js";
import { PersistError, PersistNotFoundError, PersistTransitionError } from "../errors.js";
import { nonEmptyText, timestampField } from "../fields.js";
import { ImportRecordingError, unrecordedPaths } from "./outcome.js";
import {
  assertPlan,
  assertResult,
  plannedFileRows,
  positiveInteger,
  reasonCodeOf,
  stagedSourceOf,
} from "./plan.js";
import {
  IMPORT_COLUMNS,
  fileFromRow,
  importFromRow,
  readFileRows,
  readImportRow,
  requireImport,
  type ImportRow,
} from "./rows.js";
import {
  IMPORT_FILE_STATE,
  IMPORT_SOURCE,
  IMPORT_SOURCES,
  IMPORT_STATE,
  isImportSource,
  type ImportFileRecord,
  type ImportIntentInput,
  type ImportReasonCode,
  type ImportRecord,
  type ImportSettlement,
  type ImportState,
  type ImportStore,
  type LibraryRecorder,
  type SqlImportStoreOptions,
} from "./types.js";

export function requireApprovedImportDecision(id: number): Decision {
  const decisionId = positiveInteger(id, "import.decisionId");
  const decision = getDecision(decisionId);
  if (decision === null) throw new PersistNotFoundError("decision", String(decisionId));
  if (decision.outcome !== OUTCOME.approved) {
    throw new PersistError(
      "invalid-input",
      `decision ${decisionId} is ${decision.outcome}; only an approved decision may authorise an import`,
    );
  }
  return decision;
}

export class SqlImportStore implements ImportStore {
  private readonly clock: () => number;

  constructor(options: SqlImportStoreOptions = {}) {
    this.clock = options.now ?? Date.now;
  }

  async recordIntent(input: ImportIntentInput): Promise<ImportRecord> {
    const id = nonEmptyText(input.id, "import.id");
    const grabId =
      input.grabId === undefined || input.grabId === null
        ? null
        : nonEmptyText(input.grabId, "import.grabId");
    const source =
      input.source ?? (grabId === null ? IMPORT_SOURCE.manual : IMPORT_SOURCE.grab);
    if (!isImportSource(source)) {
      throw new TypeError(`import.source must be one of ${IMPORT_SOURCES.join(", ")}`);
    }
    if (source === IMPORT_SOURCE.grab && grabId === null) {
      throw new TypeError("a grab import must name the grab it records");
    }
    if (source === IMPORT_SOURCE.manual && grabId !== null) {
      throw new TypeError("a manual import has no grab; the request is its authority");
    }
    const decisionId = input.decisionId === undefined || input.decisionId === null
      ? null
      : positiveInteger(input.decisionId, "import.decisionId");
    const targetRoot = nonEmptyText(input.targetRoot, "import.targetRoot");
    const plan = assertPlan(input.plan);
    const at = timestampField(this.clock(), "now");

    // The decision link is checked before the intent, which is before any byte:
    // an unknown or unapproved decision must fail cheaply, not after the files
    // are on disk with no authority to record them.
    if (decisionId !== null) requireApprovedImportDecision(decisionId);

    return tx((database) => {
      if (readImportRow(database, id) !== null) {
        throw new PersistTransitionError("import", id, "an import id is written once");
      }
      if (grabId !== null) {
        const grab = database.prepare("SELECT 1 AS found FROM grabs WHERE id = ?").get(grabId);
        if (grab === undefined) throw new PersistNotFoundError("grab", grabId);
      }

      database
        .prepare(
          `INSERT INTO imports
             (id, grab_id, source, decision_id, state, target_root, planned_json,
              result_json, reason, reason_code, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, '${IMPORT_STATE.placing}', ?, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(id, grabId, source, decisionId, targetRoot, JSON.stringify(plan), at, at);

      const insertFile = database.prepare(
        `INSERT INTO import_files
           (import_id, source_path, target_path, size_bytes, placed_as, state, error)
         VALUES (?, ?, ?, NULL, NULL, '${IMPORT_FILE_STATE.planned}', NULL)`,
      );
      for (const row of plannedFileRows(plan)) {
        insertFile.run(id, row.sourcePath, row.targetPath);
      }

      return importFromRow(requireImport(database, id));
    });
  }

  async markPlaced(id: string, result: ImportResult): Promise<ImportRecord> {
    const record = assertResult(result);
    if (record.dryRun) {
      throw new PersistError(
        "invalid-input",
        "a dry-run result must never be recorded as placed; run the import with mode apply",
      );
    }
    const importId = nonEmptyText(id, "import.id");
    const at = timestampField(this.clock(), "now");

    return tx((database) => {
      const current = requireImport(database, importId);
      if (current.state !== IMPORT_STATE.placing) {
        throw new PersistTransitionError(
          "import",
          importId,
          `markPlaced needs a placing import (found ${current.state})`,
        );
      }

      const rows = readFileRows(database, importId);
      const byTarget = new Map(rows.map((row) => [row.target_path, row]));

      const updatePlaced = database.prepare(
        `UPDATE import_files SET size_bytes = ?, placed_as = ?,
           state = '${IMPORT_FILE_STATE.placed}', error = NULL
         WHERE import_id = ? AND target_path = ? AND state = '${IMPORT_FILE_STATE.planned}'`,
      );
      for (const placement of record.placed) {
        if (!byTarget.has(placement.path)) {
          throw new PersistError(
            "invalid-input",
            `placed path is not in the recorded plan: ${placement.path}`,
          );
        }
        const updated = updatePlaced.run(
          placement.bytes,
          placement.how,
          importId,
          placement.path,
        );
        if (Number(updated.changes) === 0) {
          throw new PersistTransitionError(
            "import",
            importId,
            `file ${placement.path} is not a planned row`,
          );
        }
      }

      // A placement refusal names the path the step tried to read. For a
      // replacement's hold that is the library target; for its finalize it is
      // the staged copy beside it, which the row's source was before staging.
      // Both name the row the finalize owns, so the staged path is mapped back
      // to the source the row carries.
      const staged = stagedSourceOf(record.planned);
      const updateRefused = database.prepare(
        `UPDATE import_files SET state = '${IMPORT_FILE_STATE.refused}', error = ?
         WHERE import_id = ? AND state = '${IMPORT_FILE_STATE.planned}'
           AND (source_path = ? OR target_path = ?)`,
      );
      for (const refusal of record.refused) {
        const path = staged.get(refusal.path) ?? refusal.path;
        updateRefused.run(`${refusal.code}: ${refusal.message}`, importId, path, path);
      }

      const counted = database
        .prepare(
          `SELECT COUNT(*) AS count FROM import_files
            WHERE import_id = ? AND state = '${IMPORT_FILE_STATE.placed}'`,
        )
        .get(importId) as unknown as { count: number };
      const nextState: ImportState =
        Number(counted.count) > 0 ? IMPORT_STATE.placed : IMPORT_STATE.refused;

      // A refused import is terminal and must be readable as such: the code is
      // the first refusal's, and the sentence names every code so one glance
      // explains the outcome without parsing `result_json`.
      const codes = [...new Set(record.refused.map((refusal) => refusal.code))];
      const refusedReason =
        nextState === IMPORT_STATE.refused
          ? `every file was refused: ${codes.length === 0 ? "nothing-placed" : codes.join(", ")}`
          : null;
      const refusedCode =
        nextState === IMPORT_STATE.refused ? (codes[0] ?? "nothing-placed") : null;

      database
        .prepare(
          `UPDATE imports
             SET state = ?, result_json = ?, reason = ?, reason_code = ?, updated_at_ms = epoch_ms(?)
           WHERE id = ?`,
        )
        .run(
          nextState,
          JSON.stringify(record),
          refusedReason,
          reasonCodeOf(refusedCode, "import.reasonCode"),
          at,
          importId,
        );

      return importFromRow(requireImport(database, importId));
    });
  }

  async commit(id: string): Promise<ImportRecord> {
    return this.commitWith(id);
  }

  async settlePlaced(id: string, recorder: LibraryRecorder = recordLibraryPlacements): Promise<ImportSettlement> {
    let recordings: readonly LibraryRecording[] | null = null;
    const record = this.commitWith(id, (placed) => {
      if (placed.decisionId === null || placed.result === null) {
        throw new PersistTransitionError("import", id, "the recorded placement has no decision or result");
      }
      try {
        recordings = recorder({ decisionId: placed.decisionId, placements: placed.result.placed });
      } catch (error) {
        throw new ImportRecordingError("recording-failed", messageOf(error));
      }
      const missing = unrecordedPaths(placed.decisionId, placed.result.placed, recordings);
      if (missing.length > 0) {
        throw new ImportRecordingError("library-row-missing", `no library row for ${missing.join(", ")}`);
      }
    });
    return { record, recordings };
  }

  private commitWith(id: string, beforeCommit?: (record: ImportRecord) => void): ImportRecord {
    const importId = nonEmptyText(id, "import.id");
    const at = timestampField(this.clock(), "now");

    return tx((database) => {
      const current = requireImport(database, importId);
      if (current.state === IMPORT_STATE.committed) return importFromRow(current);
      if (current.state !== IMPORT_STATE.placed) {
        throw new PersistTransitionError(
          "import",
          importId,
          `commit needs a placed import (found ${current.state})`,
        );
      }

      const counted = database
        .prepare(
          `SELECT COUNT(*) AS count FROM import_files
            WHERE import_id = ? AND state = '${IMPORT_FILE_STATE.placed}'`,
        )
        .get(importId) as unknown as { count: number };
      if (Number(counted.count) === 0) {
        throw new PersistTransitionError(
          "import",
          importId,
          "an import cannot commit without a placed file row",
        );
      }

      if (beforeCommit !== undefined) beforeCommit(importFromRow(current));
      database
        .prepare(
          `UPDATE imports SET state = '${IMPORT_STATE.committed}', updated_at_ms = epoch_ms(?)
            WHERE id = ?`,
        )
        .run(at, importId);
      return importFromRow(requireImport(database, importId));
    });
  }

  async fail(
    id: string,
    reason: string,
    options: { readonly code?: ImportReasonCode } = {},
  ): Promise<ImportRecord> {
    const importId = nonEmptyText(id, "import.id");
    const why = nonEmptyText(reason, "import.reason");
    const code = reasonCodeOf(options.code, "import.reasonCode");
    const at = timestampField(this.clock(), "now");

    return tx((database) => {
      const current = requireImport(database, importId);
      if (current.state === IMPORT_STATE.committed) {
        throw new PersistTransitionError("import", importId, "a committed import is final");
      }

      database
        .prepare(
          `UPDATE imports
             SET state = '${IMPORT_STATE.failed}', reason = ?, reason_code = ?,
                 updated_at_ms = epoch_ms(?)
           WHERE id = ?`,
        )
        .run(why, code, at, importId);
      return importFromRow(requireImport(database, importId));
    });
  }

  async getImport(id: string): Promise<ImportRecord | null> {
    if (typeof id !== "string" || id.length === 0) return null;
    const row = readImportRow(db(), id);
    return row === null ? null : importFromRow(row);
  }

  async listImports(): Promise<readonly ImportRecord[]> {
    const rows = db()
      .prepare(`SELECT ${IMPORT_COLUMNS} FROM imports ORDER BY created_at_ms DESC, id DESC`)
      .all() as unknown as ImportRow[];
    return rows.map(importFromRow);
  }

  async latestForGrabs(grabIds: readonly string[]): Promise<ReadonlyMap<string, ImportRecord>> {
    const latest = new Map<string, ImportRecord>();
    const ids = [...new Set(grabIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (ids.length === 0) return latest;
    // Chunked for the same reason as the scan selection: SQLite's variable
    // ceiling is a build flag, and a finished-grab page can be large.
    for (const chunk of chunksOf(ids)) {
      const rows = db()
        .prepare(
          `SELECT ${IMPORT_COLUMNS} FROM imports
            WHERE grab_id IN (${sqlPlaceholders(chunk.length)})
            ORDER BY created_at_ms DESC, id DESC`,
        )
        .all(...chunk) as unknown as ImportRow[];
      for (const row of rows) {
        const grabId = row.grab_id;
        if (grabId === null || latest.has(grabId)) continue;
        latest.set(grabId, importFromRow(row));
      }
    }
    return latest;
  }

  async getFiles(importId: string): Promise<readonly ImportFileRecord[]> {
    if (typeof importId !== "string" || importId.length === 0) return [];
    return readFileRows(db(), importId).map(fileFromRow);
  }
}
