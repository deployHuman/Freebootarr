/**
 * The library table's statements.
 *
 * The record is *a file an approved decision placed*, so this file holds the
 * insert, the two equality reads, the paged read and the count aggregates —
 * nothing that decides anything. Which rows a query asks for, how a text match
 * is spelled, the page bounds and the mapping from a row to an entry all stay in
 * `library/index.ts`, because they are the record's rules rather than its
 * storage.
 *
 * The row shape is exported so the caller can map it; another module should not
 * query this table through here. `persist/index.ts` re-exports it, which means a
 * caller who genuinely needs a raw row reaches it the same way it reaches every
 * other store.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { db, tx, type DatabaseSync } from "../db.js";

export interface LibraryRow {
  id: number;
  recorded_at: string;
  decided_at: string | null;
  decision_id: number | null;
  origin: string;
  media_type: string;
  subject_kind: string;
  subject_id: string;
  subject_name: string;
  path: string;
  size_bytes: number;
  placed_how: string;
  quality_json: string | null;
  components_json: string | null;
  revision_json: string | null;
  updated_at: string | null;
}

/**
 * The column list, in one place.
 *
 * An equality lookup and a paged read must select the same columns or
 * `rowToEntry` has two shapes to survive; naming them once is what keeps the two
 * reads interchangeable.
 */
const COLUMNS =
  "id, recorded_at, decided_at, decision_id, origin, media_type, subject_kind, subject_id, " +
  "subject_name, path, size_bytes, placed_how, quality_json, components_json, " +
  "revision_json, updated_at";

/**
 * `ON CONFLICT (decision_id, path) DO NOTHING` is the idempotency rule: a second
 * import of the same file under the same decision is the same row, not a
 * duplicate and not an error.
 */
const INSERT_SQL = `INSERT INTO library_entries
  (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
   subject_name, path, size_bytes, placed_how, quality_json, components_json,
   revision_json, updated_at_ms)
  VALUES (epoch_ms(?), epoch_ms(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?))
  ON CONFLICT DO NOTHING`;

/** The columns one insert fills, named by the caller's own field names. */
export interface LibraryInsert {
  readonly recordedAt: string;
  readonly decidedAt: string | null;
  readonly decisionId: number | null;
  readonly origin: "import" | "adopted" | "organised";
  readonly mediaType: string;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly placedHow: string;
  readonly qualityJson: string | null;
  readonly componentsJson: string | null;
  readonly revisionJson: string | null;
  readonly updatedAt: string | null;
}

export interface LibraryInsertResult {
  readonly row: LibraryRow;
  /** True only when this call wrote the row; false when it already existed. */
  readonly created: boolean;
}

/**
 * Insert adopted rows and read them back by path.
 *
 * The partial unique index on `path` for non-import rows is the idempotency
 * rule. A path that already holds an import row is a different fact, so the
 * insert does nothing and the caller decides whether that is "already owned"
 * or a duplicate of its own adoption.
 */
export function insertAdoptedLibraryRows(
  rows: readonly LibraryInsert[],
): LibraryInsertResult[] {
  if (rows.length === 0) return [];
  return tx((database: DatabaseSync) => {
    const insert = database.prepare(INSERT_SQL);
    const read = database.prepare(
      `SELECT ${COLUMNS} FROM library_entries WHERE path = ? ORDER BY id DESC LIMIT 1`,
    );
    return rows.map((row) => {
      const result = insert.run(
        row.recordedAt,
        row.decidedAt,
        row.decisionId,
        row.origin,
        row.mediaType,
        row.subjectKind,
        row.subjectId,
        row.subjectName,
        row.path,
        row.sizeBytes,
        row.placedHow,
        row.qualityJson,
        row.componentsJson,
        row.revisionJson,
        row.updatedAt,
      );
      const written = read.get(row.path) as unknown as LibraryRow | undefined;
      if (written === undefined) {
        throw new Error(`library row at ${row.path} is missing after its insert`);
      }
      return { row: written, created: Number(result.changes) === 1 };
    });
  });
}

/** The organiser's path change: one row follows the bytes that moved. */
export function updateLibraryRowPath(input: {
  readonly id: number;
  readonly path: string;
  readonly sizeBytes: number;
  readonly placedHow: string;
  readonly origin: "import" | "adopted" | "organised";
  readonly updatedAt: string;
}): LibraryRow | undefined {
  db()
    .prepare(
      `UPDATE library_entries
          SET path = ?, size_bytes = ?, placed_how = ?, origin = ?, updated_at_ms = epoch_ms(?)
        WHERE id = ?`,
    )
    .run(
      input.path,
      input.sizeBytes,
      input.placedHow,
      input.origin,
      input.updatedAt,
      input.id,
    );
  return selectLibraryRow(input.id);
}

/**
 * Insert every placement and read each row back, in one transaction.
 *
 * The read is inside the same transaction as the insert on purpose: a row that
 * the insert did not write and the read cannot find means the schema no longer
 * matches this module, and that has to fail the whole commit rather than half of
 * it.
 */
export function insertLibraryRows(rows: readonly LibraryInsert[]): LibraryInsertResult[] {
  if (rows.length === 0) return [];
  return tx((database: DatabaseSync) => {
    const insert = database.prepare(INSERT_SQL);
    const read = database.prepare(
      `SELECT ${COLUMNS} FROM library_entries WHERE decision_id = ? AND path = ?`,
    );

    return rows.map((row) => {
      const result = insert.run(
        row.recordedAt,
        row.decidedAt,
        row.decisionId,
        row.origin,
        row.mediaType,
        row.subjectKind,
        row.subjectId,
        row.subjectName,
        row.path,
        row.sizeBytes,
        row.placedHow,
        row.qualityJson,
        row.componentsJson,
        row.revisionJson,
        row.updatedAt,
      );
      const written = read.get(row.decisionId, row.path) as unknown as LibraryRow | undefined;
      if (written === undefined) {
        throw new Error(
          `library row for decision ${row.decisionId} at ${row.path} is missing after its insert`,
        );
      }
      return { row: written, created: Number(result.changes) === 1 };
    });
  });
}

/**
 * One page of rows. The `where` clause and its parameters are the caller's —
 * this function does not decide what a query means, only how it is executed, and
 * the parameters are bound rather than interpolated.
 */
export function selectLibraryPage(input: {
  readonly where: readonly string[];
  readonly params: readonly (string | number)[];
  readonly limit: number;
  readonly offset: number;
}): LibraryRow[] {
  const sql =
    `SELECT ${COLUMNS} FROM library_entries` +
    (input.where.length > 0 ? ` WHERE ${input.where.join(" AND ")}` : "") +
    " ORDER BY id DESC LIMIT ? OFFSET ?";
  return db()
    .prepare(sql)
    .all(...input.params, input.limit, input.offset) as unknown as LibraryRow[];
}

/**
 * The newest row at one exact path, or undefined.
 *
 * A path can appear more than once because the schema keys a row by
 * `(decision, path)`, so an upgrade adds a row for the new decision and the
 * previous placement stays as older evidence. The newest is what is on disk.
 */
export function selectLibraryRowByPath(path: string): LibraryRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_entries WHERE path = ? ORDER BY id DESC LIMIT 1`)
    .get(path) as unknown as LibraryRow | undefined;
}

/**
 * Follow the bytes that moved: the newest row at `from` now names `to`.
 *
 * A path with no row is not an error — organise can move a confirmed file that
 * was never adopted — so the caller gets null and still has its journal row.
 */
export function moveLibraryRowPath(input: {
  readonly from: string;
  readonly to: string;
  readonly sizeBytes: number;
  readonly placedHow: string;
  readonly origin: "import" | "adopted" | "organised" | null;
  readonly updatedAt: string;
}): LibraryRow | null {
  const existing = selectLibraryRowByPath(input.from);
  if (existing === undefined) return null;
  // An adopted row has no placement, so its mechanism stays `adopted` even
  // after the organiser moves it; only its path and origin change. The schema's
  // CHECK is the same rule, and this is where the two met.
  const origin = input.origin ?? existing.origin;
  const placedHow = origin === "adopted" ? "adopted" : input.placedHow;
  db()
    .prepare(
      `UPDATE library_entries
          SET path = ?, size_bytes = ?, placed_how = ?, origin = ?, updated_at_ms = epoch_ms(?)
        WHERE id = ?`,
    )
    .run(
      input.to,
      input.sizeBytes,
      placedHow,
      origin,
      input.updatedAt,
      existing.id,
    );
  return selectLibraryRow(existing.id) ?? null;
}

/** Whether any row names this exact subject, for the wanted ownership oracle. */
export function selectLibrarySubjectExists(input: {
  readonly mediaType: string;
  readonly subjectKind: string;
  readonly subjectId: string;
}): boolean {
  const row = db()
    .prepare(
      `SELECT 1 AS found FROM library_entries
        WHERE media_type = ? AND subject_kind = ? AND subject_id = ? LIMIT 1`,
    )
    .get(input.mediaType, input.subjectKind, input.subjectId) as unknown as
    | { found: number }
    | undefined;
  return row !== undefined;
}

export function selectLibraryRow(id: number): LibraryRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM library_entries WHERE id = ?`)
    .get(id) as unknown as LibraryRow | undefined;
}

/** The three aggregate reads behind `libraryStats`, in one round trip each. */
export function selectLibraryCounts(): {
  readonly total: number;
  readonly media: readonly { media_type: string; count: number }[];
  readonly quality: readonly { label: string | null; count: number }[];
} {
  const total =
    (
      db().prepare("SELECT COUNT(*) AS count FROM library_entries").get() as unknown as {
        count: number;
      }
    )?.count ?? 0;

  const media = db()
    .prepare("SELECT media_type, COUNT(*) AS count FROM library_entries GROUP BY media_type")
    .all() as unknown as { media_type: string; count: number }[];

  const quality = db()
    .prepare(
      `SELECT json_extract(quality_json, '$.label') AS label, COUNT(*) AS count
         FROM library_entries
        WHERE quality_json IS NOT NULL
        GROUP BY label
        ORDER BY count DESC, label ASC`,
    )
    .all() as unknown as { label: string | null; count: number }[];

  return { total: Number(total), media, quality };
}
