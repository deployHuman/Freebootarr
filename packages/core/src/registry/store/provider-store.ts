import type { BackupChangeSet, BackupFieldError } from "../../backup/types.js";
import { appendEvent } from "../../events/stream.js";
import { isRecord } from "../../json.js";
import type { Logger } from "../../logs/logger.js";
import { loggerFor } from "../../logs/root.js";
import {
  inProviderTransaction,
  selectProvider,
  selectProviders,
  type ProviderInsert,
  type ProviderRow,
  type ProviderUpdate,
} from "../../persist/registry.js";
import { SecretStore, type SecretKeyringOptions } from "../../secrets/index.js";
import { implementationFor } from "../implementations.js";
import {
  isProviderKind,
  ProviderArchivedError,
  ProviderNotFoundError,
  ProviderUnavailableError,
  ProviderValidationError,
  type ProviderFieldError,
  type ProviderFilter,
  type ProviderInput,
  type ProviderKind,
  type ProviderUpdateInput,
  type ProviderView,
  type ProviderWithSecrets,
} from "../types.js";
import {
  importProviderBackupRecords,
  type ProviderBackupRecord,
} from "./backup.js";
import { PROVIDER_EVENTS } from "./constants.js";
import { validateCreateInput, validateUpdateInput } from "./inputs.js";
import { decryptRow, parseObject, sealSecrets, stableJson, viewOfRow } from "./rows.js";

export interface ProviderStoreOptions extends SecretKeyringOptions {
  readonly clock?: () => string;
  /** Recorded on every event this store appends. */
  readonly actor?: string;
  readonly logger?: Logger;
  /** Injected box; overrides `env`, `keyFile` and `key`. */
  readonly secretStore?: SecretStore;
}

export class ProviderStore {
  readonly #clock: () => string;
  readonly #actor: string;
  readonly #logger: Logger;
  readonly #box: SecretStore;

  constructor(options: ProviderStoreOptions = {}) {
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#actor = options.actor ?? "system";
    this.#logger = options.logger ?? loggerFor("providers");
    this.#box = options.secretStore ?? new SecretStore(options);
  }

  // ------------------------------------------------------------------- reads

  list(filter: ProviderFilter = {}): ProviderView[] {
    if (filter.kind !== undefined && !isProviderKind(filter.kind)) {
      throw new ProviderValidationError("list refused", [
        { field: "kind", message: `must be one of ${["download-client", "site"].join(", ")}` },
      ]);
    }

    const clauses: string[] = [];
    const parameters: string[] = [];
    if (filter.kind !== undefined) {
      clauses.push("kind = ?");
      parameters.push(filter.kind);
    }
    if (filter.includeArchived !== true) clauses.push("archived_at IS NULL");

    const rows = selectProviders({ where: clauses, params: parameters });
    return rows.map((row) => this.#view(row));
  }

  get(id: string): ProviderView | null {
    const row = this.#row(id);
    return row === null ? null : this.#view(row);
  }

  /**
   * The single door that opens a secret. Never used by a read path, and never
   * by the HTTP layer: instantiation and the connection test are the only
   * callers.
   */
  withSecrets(id: string): ProviderWithSecrets | null {
    const row = this.#row(id);
    if (row === null) return null;
    return { record: this.#view(row), secrets: this.#decrypt(row) };
  }

  // ------------------------------------------------------------------ writes

  create(input: ProviderInput): ProviderView {
    const raw = input as unknown;
    if (!isRecord(raw)) {
      throw new ProviderValidationError("the provider was refused", [
        { field: "body", message: "must be an object" },
      ]);
    }

    const errors: ProviderFieldError[] = [];
    const validated = validateCreateInput(raw, (id) => this.#row(id), errors);
    const { id, kind, implementation, name, enabled, settings, cleaned, descriptor } = validated;

    if (descriptor === null) this.#refuse(id, errors);
    if (errors.length > 0) this.#refuse(id, errors);

    const at = this.#clock();
    const sealed = sealSecrets(this.#box, id, cleaned);

    const view = inProviderTransaction((writes) => {
      writes.insert({
        id,
        kind,
        implementation,
        name,
        enabled: enabled ? 1 : 0,
        settingsJson: JSON.stringify(settings),
        ...sealed,
        createdAt: at,
        updatedAt: at,
      } satisfies ProviderInsert);

      appendEvent({
        type: PROVIDER_EVENTS.created,
        actor: this.#actor,
        at,
        subjectKind: "provider",
        subjectId: id,
        payload: { providerId: id, kind, implementation, name, enabled },
      });

      return this.#view(this.#row(id) as ProviderRow);
    });

    this.#logger.info("provider created", { providerId: id, kind, implementation });
    return view;
  }

  update(id: string, input: ProviderUpdateInput): ProviderView {
    const row = this.#existing(id);
    if (row.archived_at !== null) throw new ProviderArchivedError(id);

    const raw = input as unknown;
    if (!isRecord(raw)) {
      throw new ProviderValidationError("the update was refused", [
        { field: "body", message: "must be an object" },
      ]);
    }

    const errors: ProviderFieldError[] = [];
    const { name, enabled, settings, cleaned } = validateUpdateInput(
      row,
      raw,
      () => this.#decrypt(row),
      errors,
    );
    if (errors.length > 0) this.#refuse(id, errors);

    const at = this.#clock();
    let sealed = {
      secretEnvelope: row.secret_envelope,
      secretHintJson: row.secret_hint_json,
    };
    if (cleaned !== null) sealed = sealSecrets(this.#box, id, cleaned);

    const changed: string[] = [];
    if (name !== row.name) changed.push("name");
    if (enabled !== (row.enabled === 1)) changed.push("enabled");
    if (stableJson(settings) !== stableJson(parseObject(row.settings_json, "settings_json"))) {
      changed.push("settings");
    }
    // The plaintext is never compared, only the fact that the secret fields
    // were touched: an unchanged password is still a rewritten ciphertext.
    if (cleaned !== null) changed.push("secrets");

    const view = inProviderTransaction((writes) => {
      writes.update(
        id,
        {
          name,
          enabled: enabled ? 1 : 0,
          settingsJson: JSON.stringify(settings),
          ...sealed,
          updatedAt: at,
        } satisfies ProviderUpdate,
      );

      appendEvent({
        type: PROVIDER_EVENTS.updated,
        actor: this.#actor,
        at,
        subjectKind: "provider",
        subjectId: id,
        payload: { providerId: id, kind: row.kind, implementation: row.implementation, changed },
      });

      return this.#view(this.#row(id) as ProviderRow);
    });

    this.#logger.info("provider updated", { providerId: id, changed });
    return view;
  }

  setEnabled(id: string, enabled: boolean): ProviderView {
    const row = this.#existing(id);
    if (row.archived_at !== null) throw new ProviderArchivedError(id);
    if (typeof enabled !== "boolean") {
      throw new ProviderValidationError("the change was refused", [
        { field: "enabled", message: "must be a boolean" },
      ]);
    }

    if (enabled) {
      const descriptor = implementationFor(row.kind as ProviderKind, row.implementation);
      if (descriptor === null) {
        throw new ProviderUnavailableError(row.implementation, "unknown-implementation");
      }
      if (!descriptor.available) {
        throw new ProviderUnavailableError(
          row.implementation,
          descriptor.unavailableReason ?? "not-implemented",
        );
      }
    }

    if ((row.enabled === 1) === enabled) return this.#view(row);

    const at = this.#clock();
    const view = inProviderTransaction((writes) => {
      writes.setEnabled(id, enabled ? 1 : 0, at);

      appendEvent({
        type: enabled ? PROVIDER_EVENTS.enabled : PROVIDER_EVENTS.disabled,
        actor: this.#actor,
        at,
        subjectKind: "provider",
        subjectId: id,
        payload: { providerId: id, kind: row.kind, implementation: row.implementation },
      });

      return this.#view(this.#row(id) as ProviderRow);
    });

    this.#logger.info(enabled ? "provider enabled" : "provider disabled", { providerId: id });
    return view;
  }

  /**
   * The documented delete: a tombstone, not a row removal. Idempotent, so a
   * retried request is not an error and an archived id stays resolvable for
   * every decision, grab or event that wrote it down.
   */
  archive(id: string): ProviderView {
    const row = this.#existing(id);
    if (row.archived_at !== null) return this.#view(row);

    const at = this.#clock();
    const view = inProviderTransaction((writes) => {
      writes.archive(id, at);

      appendEvent({
        type: PROVIDER_EVENTS.archived,
        actor: this.#actor,
        at,
        subjectKind: "provider",
        subjectId: id,
        payload: {
          providerId: id,
          kind: row.kind,
          implementation: row.implementation,
          name: row.name,
        },
      });

      return this.#view(this.#row(id) as ProviderRow);
    });

    this.#logger.info("provider archived", { providerId: id });
    return view;
  }

  // ----------------------------------------------------------------- backups

  /**
   * Active provider rows with decrypted secrets, for the encrypted
   * configuration backup. Never a wire shape: only the backup module calls it.
   */
  exportBackupRecords(): ProviderBackupRecord[] {
    return selectProviders({ where: ["archived_at IS NULL"], params: [] }).map((row) => ({
      id: row.id,
      kind: row.kind as ProviderKind,
      implementation: row.implementation,
      name: row.name,
      enabled: row.enabled === 1,
      settings: parseObject(row.settings_json, "settings_json"),
      secrets: this.#decrypt(row),
    }));
  }

  /**
   * Merge provider records by id. Everything is validated before any row is
   * written, so one bad record refuses the whole batch. Archived tombstones
   * stay untouched and are a conflict, never silently resurrected.
   */
  importBackupRecords(
    value: unknown,
    options: {
      readonly dryRun?: boolean;
      readonly actor?: string;
      readonly allowedDefinitionIds?: ReadonlySet<string>;
    } = {},
  ):
    | { readonly ok: true; readonly changes: BackupChangeSet }
    | { readonly ok: false; readonly errors: BackupFieldError[] } {
    return importProviderBackupRecords(value, options, {
      box: this.#box,
      clock: this.#clock,
      actor: this.#actor,
      findRow: (id) => this.#row(id),
      decrypt: (row) => this.#decrypt(row),
    });
  }

  // ---------------------------------------------------------------- internals

  #row(id: string): ProviderRow | null {
    if (typeof id !== "string" || id.length === 0) return null;
    return selectProvider(id) ?? null;
  }

  #existing(id: string): ProviderRow {
    const row = this.#row(id);
    if (row === null) throw new ProviderNotFoundError(id);
    return row;
  }

  #refuse(id: string, errors: ProviderFieldError[]): never {
    // The refusal is recorded as a diagnostic line by field, never by value: a
    // rejected secret must not reach the log.
    this.#logger.warn("provider refused", { providerId: id, fields: errors.map((e) => e.field) });
    throw new ProviderValidationError(
      `the provider was refused: ${errors.map((error) => `${error.field} ${error.message}`).join("; ")}`,
      errors,
    );
  }

  #decrypt(row: ProviderRow): Record<string, string> {
    return decryptRow(this.#box, row);
  }

  #view(row: ProviderRow): ProviderView {
    return viewOfRow(row);
  }
}
