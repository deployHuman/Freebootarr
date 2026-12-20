/**
 * The provider store: validated rows, encrypted secrets, an audit trail.
 *
 * Decisions this module makes, and why:
 *
 * - **A duplicate id is refused, never an overwrite.** The id is a stable slug
 *   that a decision, a grab or a plugin may write down; letting a create
 *   replace an existing instance would silently re-bind that reference.
 * - **Delete is an archive.** A hard delete would orphan any record that names
 *   the id. Archiving keeps the id resolvable, drops the secret and leaves the
 *   row disabled, so history renders "provider X (removed)" instead of
 *   "unknown". The id is never re-usable afterwards.
 * - **`kind` and `implementation` are immutable.** Changing the adapter under
 *   settings that were validated for another one would reinterpret stored
 *   fields. Archive and create instead.
 * - **`settings` is replaced whole on update; `secrets` merges by field.** A
 *   form that omits a setting means to remove it; a form that omits a password
 *   means "leave it alone" because the UI only ever sees the mask.
 * - **Defaults are not persisted.** The row holds what the operator supplied;
 *   the implementation descriptor supplies the rest at instantiation. An
 *   improved default therefore reaches an existing instance.
 * - **Mutations append events.** The event stream is the audit trail for a
 *   configuration change; the payload records ids, names and changed field
 *   names, never a settings value and never a secret.
 *
 * A read path never decrypts. `list` and `get` return the mask stored beside
 * the ciphertext, so an unreadable key makes instantiation fail loudly rather
 * than making every listing fail.
 *
 * The implementation lives in `./store/`: validation in `validation.ts`,
 * create/update checks in `inputs.ts`, row decoding in `rows.ts`, backup
 * import/export in `backup.ts` and the persistence class in `provider-store.ts`.
 */

export { ProviderStore, type ProviderStoreOptions } from "./store/provider-store.js";
export type { ProviderBackupRecord } from "./store/backup.js";
