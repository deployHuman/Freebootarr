/**
 * The token store's SQL: the six statements that read and write `api_tokens`.
 *
 * The public surface (`TokenStore`, its options and the verification rules)
 * stays in `auth/store.ts`, which calls these; the SQL lives here so the module
 * that mints and verifies tokens cannot reach the connection. The row shapes and
 * the column lists are exported because the caller needs the row, not because
 * another module should query it.
 *
 * Nothing here decides anything: no hashing, no expiry, no revocation policy.
 * A token is written as its sha256 because the caller hands over a hash; the
 * plaintext never reaches this file.
 *
 * Single-writer only, like every store here: this opens the process `db()`
 * connection and never a second one. A worker gets an HTTP port, not this file.
 */

import { db } from "../db.js";

export interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  hash: string;
  scopes_json: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

/** A row without the hash: the only shape a list or a get may return. */
export type PublicTokenRow = Omit<TokenRow, "hash">;

/** The values one INSERT needs, named after the columns they fill. */
export interface TokenInsert {
  id: string;
  name: string;
  prefix: string;
  /** sha256 of the whole composed token; the plaintext is never stored. */
  hash: string;
  scopesJson: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

const PUBLIC_COLUMNS =
  "id, name, prefix, scopes_json, created_at, expires_at, revoked_at, last_used_at";
const ROW_COLUMNS = `${PUBLIC_COLUMNS}, hash`;

/** Throws on a duplicate prefix; the caller owns the re-draw policy. */
export function insertToken(row: TokenInsert): void {
  db()
    .prepare(`INSERT INTO api_tokens (id, name, prefix, hash, scopes_json, created_at_ms, expires_at_ms, revoked_at_ms, last_used_at_ms) VALUES (?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?), epoch_ms(?), epoch_ms(?))`)
    .run(
      row.id,
      row.name,
      row.prefix,
      row.hash,
      row.scopesJson,
      row.createdAt,
      row.expiresAt,
      row.revokedAt,
      row.lastUsedAt,
    );
}

/** Every token, newest first. The hash is never selected. */
export function selectTokens(): PublicTokenRow[] {
  return db()
    .prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_tokens ORDER BY created_at_ms DESC, id ASC`)
    .all() as unknown as PublicTokenRow[];
}

export function selectToken(id: string): PublicTokenRow | undefined {
  return db()
    .prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_tokens WHERE id = ?`)
    .get(id) as unknown as PublicTokenRow | undefined;
}

/** The one read that needs the hash, for the verification path. */
export function selectTokenByPrefix(prefix: string): TokenRow | undefined {
  return db()
    .prepare(`SELECT ${ROW_COLUMNS} FROM api_tokens WHERE prefix = ?`)
    .get(prefix) as unknown as TokenRow | undefined;
}

/** One-way; a second call matches no row. Returns the number of rows changed. */
export function markTokenRevoked(id: string, at: string): number {
  const result = db()
    .prepare("UPDATE api_tokens SET revoked_at_ms = epoch_ms(?) WHERE id = ? AND revoked_at_ms IS NULL")
    .run(at, id);
  return Number(result.changes);
}

/**
 * Writes `last_used_at` only for a row that is older than `staleBefore`. The
 * UPDATE is guarded rather than read-then-write so two requests racing on the
 * same token cannot both decide the row is old and both write.
 */
export function touchTokenLastUsed(id: string, at: string, staleBefore: string): void {
  db()
    .prepare(
      "UPDATE api_tokens SET last_used_at_ms = epoch_ms(?) WHERE id = ? AND (last_used_at_ms IS NULL OR last_used_at_ms <= epoch_ms(?))",
    )
    .run(at, id, staleBefore);
}
