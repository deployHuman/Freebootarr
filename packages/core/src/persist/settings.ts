/**
 * The `settings` table's statements.
 *
 * The settings store is the largest reader in the tree and every write path
 * depends on it, which is why it is the last module to leave this directory's
 * door list. What moved here is only the SQL: the three reads, and the writer a
 * transaction hands back.
 *
 * Everything that decides stays in `settings.ts` — which keys are declared, what
 * a value means, `applyUpdates`, the "unchanged means no row" comparison, the
 * `settings.changed` event and the diagnostic breadcrumb. A store that knew
 * about the event stream would be a store with opinions.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { db, tx } from "../db.js";

export interface SettingRow {
  key: string;
  value_json: string;
  note: string | null;
  updated_at: string;
  updated_by: string;
}

const DETAILS_COLUMNS = "key, value_json, note, updated_at, updated_by";

/** Every override, newest first is not meaningful here: the key order is. */
export function selectSettingKeys(): { key: string; value_json: string }[] {
  return db()
    .prepare("SELECT key, value_json FROM settings ORDER BY key")
    .all() as unknown as { key: string; value_json: string }[];
}

/** The same rows with the audit columns `describeSettings()` publishes. */
export function selectSettingDetails(): SettingRow[] {
  return db()
    .prepare(`SELECT ${DETAILS_COLUMNS} FROM settings`)
    .all() as unknown as SettingRow[];
}

/**
 * What a settings transaction can do. `remove` is not an error when the row is
 * absent — it is how a value returning to its default is recorded — so it
 * returns whether a row went away.
 */
export interface SettingsWriter {
  remove(key: string): void;
  upsert(row: { key: string; valueJson: string; note: string | null; at: string; by: string }): void;
  /**
   * Replace the stored value without touching the audit columns. A key
   * rotation changes how a secret is stored, not the value a person saved, so
   * it must not look like an edit by the rotator.
   */
  rewriteValueJson(key: string, valueJson: string): void;
  read(key: string): SettingRow | undefined;
}

/**
 * Runs `run` inside one transaction with the writer above.
 *
 * The caller appends its `settings.changed` events inside the same callback, so
 * a row and the event that explains it commit or roll back together. That is the
 * reason for a transaction opener rather than a store-owned write: the event is
 * the caller's record, and a store that emitted it would have to know the event
 * vocabulary.
 */
export function inSettingsTransaction<T>(run: (writer: SettingsWriter) => T): T {
  return tx((database) => {
    const remove = database.prepare("DELETE FROM settings WHERE key = ?");
    const upsert = database.prepare(
      `INSERT INTO settings (key, value_json, note, updated_at_ms, updated_by)
       VALUES (?, ?, ?, epoch_ms(?), ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         note       = excluded.note,
         updated_at_ms = excluded.updated_at_ms,
         updated_by = excluded.updated_by`,
    );
    const read = database.prepare(
      `SELECT ${DETAILS_COLUMNS} FROM settings WHERE key = ?`,
    );
    const rewrite = database.prepare("UPDATE settings SET value_json = ? WHERE key = ?");

    return run({
      remove(key) {
        remove.run(key);
      },
      upsert(row) {
        upsert.run(row.key, row.valueJson, row.note, row.at, row.by);
      },
      rewriteValueJson(key, valueJson) {
        rewrite.run(valueJson, key);
      },
      read(key) {
        return read.get(key) as unknown as SettingRow | undefined;
      },
    });
  });
}
