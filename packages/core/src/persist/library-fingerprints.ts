/**
 * The fingerprint cache's statements.
 *
 * The reader decides freshness; this module only stores and reads. A row is
 * upserted on the file's identity, so a second fingerprint of an unchanged file
 * replaces the same row rather than growing a history nobody queries.
 */

import { db } from "../db.js";

export interface FingerprintRow {
  dev: number;
  ino: number;
  size_bytes: number;
  mtime_ms: number;
  duration_seconds: number;
  fingerprint: string;
  recording_id: string | null;
  score: number | null;
  fetched_at: string;
}

const COLUMNS =
  "dev, ino, size_bytes, mtime_ms, duration_seconds, fingerprint, recording_id, score, fetched_at";

export function selectFingerprint(input: {
  readonly dev: number;
  readonly ino: number;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}): FingerprintRow | undefined {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_fingerprints
        WHERE dev = ? AND ino = ? AND size_bytes = ? AND mtime_ns = mtime_ns(?)`,
    )
    .get(input.dev, input.ino, input.sizeBytes, input.mtimeMs) as unknown as
    | FingerprintRow
    | undefined;
}

export function selectFingerprintByValue(fingerprint: string): FingerprintRow | undefined {
  return db()
    .prepare(
      `SELECT ${COLUMNS} FROM library_fingerprints WHERE fingerprint = ? ORDER BY fetched_at_ms DESC LIMIT 1`,
    )
    .get(fingerprint) as unknown as FingerprintRow | undefined;
}

export function upsertFingerprint(row: FingerprintRow): void {
  db()
    .prepare(
      `INSERT INTO library_fingerprints
         (dev, ino, size_bytes, mtime_ns, duration_seconds, fingerprint,
          recording_id, score, fetched_at_ms)
       VALUES (?, ?, ?, mtime_ns(?), ?, ?, ?, ?, epoch_ms(?))
       ON CONFLICT (dev, ino, size_bytes, mtime_ns) DO UPDATE SET
         duration_seconds = excluded.duration_seconds,
         fingerprint = excluded.fingerprint,
         recording_id = excluded.recording_id,
         score = excluded.score,
         fetched_at_ms = excluded.fetched_at_ms`,
    )
    .run(
      row.dev,
      row.ino,
      row.size_bytes,
      row.mtime_ms,
      row.duration_seconds,
      row.fingerprint,
      row.recording_id,
      row.score,
      row.fetched_at,
    );
}
