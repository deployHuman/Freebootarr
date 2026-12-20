/**
 * The `integrations` table's statements.
 *
 * Media-server instances (and the legacy qBittorrent row) live here now rather
 * than in the state directory's JSON document; the secret envelope is sealed by
 * `IntegrationConfigStore` and only rewritten by a rotation. The SQL and row
 * shape live here so the store owns validation and crypto, not statements.
 */

import { db, txWith } from "../db.js";

export interface IntegrationRow {
  id: string;
  kind: string;
  name: string;
  base_url: string;
  username: string | null;
  category: string | null;
  playlist_user_id: string | null;
  enabled: number;
  secret_envelope: string;
  created_at_ms: number;
  updated_at_ms: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS = `id, kind, name, base_url, username, category, playlist_user_id, enabled,
  secret_envelope, created_at_ms, updated_at_ms, created_by, created_at, updated_at`;

export interface IntegrationRowInsert {
  id: string;
  kind: string;
  name: string;
  baseUrl: string;
  username: string | null;
  category: string | null;
  playlistUserId: string | null;
  enabled: number;
  secretEnvelope: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationRowUpdate {
  name: string;
  baseUrl: string;
  username: string | null;
  category: string | null;
  playlistUserId: string | null;
  enabled: number;
  secretEnvelope: string;
  updatedAt: string;
}

export interface IntegrationWrites {
  insert(row: IntegrationRowInsert): void;
  update(id: string, row: IntegrationRowUpdate): void;
  remove(id: string): void;
  /** Replace only the envelope, for a key rotation. */
  rewriteSecret(id: string, envelope: string, at: string): void;
}

const INSERT_SQL = `INSERT INTO integrations
  (id, kind, name, base_url, username, category, playlist_user_id, enabled,
   secret_envelope, created_at_ms, updated_at_ms, created_by)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?), ?)`;

const UPDATE_SQL = `UPDATE integrations
  SET name = ?, base_url = ?, username = ?, category = ?, playlist_user_id = ?,
      enabled = ?, secret_envelope = ?, updated_at_ms = epoch_ms(?)
  WHERE id = ?`;

export function inIntegrationTransaction<T>(write: (writes: IntegrationWrites) => T): T {
  return txWith(db(), (database) => {
    const insert = database.prepare(INSERT_SQL);
    const update = database.prepare(UPDATE_SQL);
    const remove = database.prepare("DELETE FROM integrations WHERE id = ?");
    const rewriteSecret = database.prepare(
      "UPDATE integrations SET secret_envelope = ?, updated_at_ms = epoch_ms(?) WHERE id = ?",
    );

    return write({
      insert: (row) => {
        insert.run(
          row.id,
          row.kind,
          row.name,
          row.baseUrl,
          row.username,
          row.category,
          row.playlistUserId,
          row.enabled,
          row.secretEnvelope,
          row.createdAt,
          row.updatedAt,
          row.createdBy,
        );
      },
      update: (id, row) => {
        update.run(
          row.name,
          row.baseUrl,
          row.username,
          row.category,
          row.playlistUserId,
          row.enabled,
          row.secretEnvelope,
          row.updatedAt,
          id,
        );
      },
      remove: (id) => {
        remove.run(id);
      },
      rewriteSecret: (id, envelope, at) => {
        rewriteSecret.run(envelope, at, id);
      },
    });
  });
}

export function selectIntegrations(): IntegrationRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM integrations ORDER BY created_at_ms, rowid`)
    .all() as unknown as IntegrationRow[];
}

export function selectIntegration(id: string): IntegrationRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM integrations WHERE id = ?`)
    .get(id) as unknown as IntegrationRow | undefined;
}

/** Every row that carries a sealed secret, for verify and rotation passes. */
export function selectIntegrationSecretEnvelopes(): { id: string; secret_envelope: string }[] {
  return db()
    .prepare("SELECT id, secret_envelope FROM integrations ORDER BY id")
    .all() as unknown as { id: string; secret_envelope: string }[];
}
