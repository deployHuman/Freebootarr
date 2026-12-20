/**
 * The process's storage-device store.
 *
 * `storage/store.ts` is deliberately handle-injected: it is a rule, not a
 * connection, and a spec hands it a temp database. The *process* needs one
 * instance over the single connection, and `persist/**` is the one home allowed
 * to say `db()` — so the door lives here rather than in the route layer.
 */

import { db } from "../db.js";
import { StorageStore } from "../storage/store.js";

/**
 * The store for this process; the same connection every other store uses.
 *
 * Deliberately not cached: `db()` is the single connection, so a new handle is a
 * new wrapper around it, not a second connection. Caching one would keep a dead
 * handle across `closeDb()`, which a test does and a restart-surviving process
 * must not.
 */
export function storageStore(): StorageStore {
  return new StorageStore({ database: db() });
}
