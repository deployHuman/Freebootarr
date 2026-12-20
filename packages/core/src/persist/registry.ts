/**
 * The `providers` table's statements: the filtered list, the equality read and
 * the four mutations, each executed inside one transaction.
 *
 * The store's rules stay in `registry/store.ts`: id and field validation, the
 * duplicate refusal, secret encryption and masking, the archive-as-tombstone
 * policy and the audit events. This file holds the SQL, the column list and the
 * row shape; the caller composes the list predicate and passes it here, and the
 * parameters are bound rather than interpolated.
 *
 * A mutation runs through `inProviderTransaction`, which prepares the writes
 * once and hands the caller a writer bound to the transaction. The caller
 * appends the audit event between the write and the read-back, so the row, its
 * event and the view returned to the caller commit or roll back together; the
 * read-back itself goes through the shared connection and therefore sees the
 * uncommitted row.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { db, txWith } from "../db.js";

export interface ProviderRow {
  id: string;
  kind: string;
  implementation: string;
  name: string;
  enabled: number;
  settings_json: string;
  secret_envelope: string | null;
  secret_hint_json: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

const COLUMNS = `id, kind, implementation, name, enabled, settings_json, secret_envelope,
  secret_hint_json, created_at, updated_at, archived_at`;

const INSERT_SQL = `INSERT INTO providers
  (id, kind, implementation, name, enabled, settings_json, secret_envelope,
   secret_hint_json, created_at_ms, updated_at_ms)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))`;

const UPDATE_SQL = `UPDATE providers
    SET name = ?, enabled = ?, settings_json = ?, secret_envelope = ?,
        secret_hint_json = ?, updated_at_ms = epoch_ms(?)
  WHERE id = ?`;

const SET_ENABLED_SQL = "UPDATE providers SET enabled = ?, updated_at_ms = epoch_ms(?) WHERE id = ?";

const ARCHIVE_SQL = `UPDATE providers
    SET enabled = 0, archived_at_ms = epoch_ms(?), updated_at_ms = epoch_ms(?), secret_envelope = NULL,
        secret_hint_json = NULL
  WHERE id = ?`;

/** The values one INSERT needs. `enabled` is the stored 0/1, not a boolean. */
export interface ProviderInsert {
  id: string;
  kind: string;
  implementation: string;
  name: string;
  enabled: number;
  settingsJson: string;
  secretEnvelope: string | null;
  secretHintJson: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The values an edit replaces; `kind` and `implementation` are immutable. */
export interface ProviderUpdate {
  name: string;
  enabled: number;
  settingsJson: string;
  secretEnvelope: string | null;
  secretHintJson: string | null;
  updatedAt: string;
}

/** The writes bound to one transaction. */
export interface ProviderWrites {
  insert(row: ProviderInsert): void;
  update(id: string, row: ProviderUpdate): void;
  setEnabled(id: string, enabled: number, at: string): void;
  /** Disable, timestamp and drop the secret in one statement. */
  archive(id: string, at: string): void;
  /** Replace only the envelope, for a key rotation; every other column stays. */
  rewriteSecret(id: string, envelope: string, at: string): void;
}

export function inProviderTransaction<T>(write: (writes: ProviderWrites) => T): T {
  return txWith(db(), (database) => {
    const insert = database.prepare(INSERT_SQL);
    const update = database.prepare(UPDATE_SQL);
    const setEnabled = database.prepare(SET_ENABLED_SQL);
    const archive = database.prepare(ARCHIVE_SQL);
    const rewriteSecret = database.prepare(
      "UPDATE providers SET secret_envelope = ?, updated_at_ms = epoch_ms(?) WHERE id = ?",
    );

    return write({
      insert: (row) => {
        insert.run(
          row.id,
          row.kind,
          row.implementation,
          row.name,
          row.enabled,
          row.settingsJson,
          row.secretEnvelope,
          row.secretHintJson,
          row.createdAt,
          row.updatedAt,
        );
      },
      update: (id, row) => {
        update.run(
          row.name,
          row.enabled,
          row.settingsJson,
          row.secretEnvelope,
          row.secretHintJson,
          row.updatedAt,
          id,
        );
      },
      setEnabled: (id, enabled, at) => {
        setEnabled.run(enabled, at, id);
      },
      archive: (id, at) => {
        archive.run(at, at, id);
      },
      rewriteSecret: (id, envelope, at) => {
        rewriteSecret.run(envelope, at, id);
      },
    });
  });
}

/** Every row that carries a sealed secret, for a verify or a rotation pass. */
export function selectSecretEnvelopes(): { id: string; secret_envelope: string }[] {
  return db()
    .prepare(
      "SELECT id, secret_envelope FROM providers WHERE secret_envelope IS NOT NULL ORDER BY id",
    )
    .all() as unknown as { id: string; secret_envelope: string }[];
}

/**
 * Every row the predicate selects, ordered by kind then id. The predicate and
 * its parameters are the caller's; the ordering is here because the list has one
 * canonical order.
 */
export function selectProviders(input: {
  readonly where: readonly string[];
  readonly params: readonly string[];
}): ProviderRow[] {
  const sql =
    `SELECT ${COLUMNS} FROM providers` +
    (input.where.length > 0 ? ` WHERE ${input.where.join(" AND ")}` : "") +
    " ORDER BY kind, id";
  return db().prepare(sql).all(...input.params) as unknown as ProviderRow[];
}

export function selectProvider(id: string): ProviderRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM providers WHERE id = ?`)
    .get(id) as unknown as ProviderRow | undefined;
}
