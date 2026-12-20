import type { BackupChangeSet, BackupFieldError } from "../../backup/types.js";
import { appendEvent } from "../../events/stream.js";
import { isRecord } from "../../json.js";
import {
  inProviderTransaction,
  type ProviderInsert,
  type ProviderRow,
  type ProviderUpdate,
} from "../../persist/registry.js";
import type { SecretStore } from "../../secrets/index.js";
import { implementationFor } from "../implementations.js";
import {
  isProviderKind,
  PROVIDER_ID_MAX_LENGTH,
  type ProviderFieldError,
  type ProviderKind,
} from "../types.js";
import { ID_PATTERN, MAX_NAME_LENGTH, PROVIDER_EVENTS, RESERVED_IDS } from "./constants.js";
import { parseObject, sealSecrets, stableJson } from "./rows.js";
import { checkFields, checkSecrets, text } from "./validation.js";

export interface ProviderBackupRecord {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly implementation: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly settings: Record<string, unknown>;
  readonly secrets: Record<string, string>;
}

export interface BackupImportContext {
  readonly box: SecretStore;
  readonly clock: () => string;
  readonly actor: string;
  readonly findRow: (id: string) => ProviderRow | null;
  readonly decrypt: (row: ProviderRow) => Record<string, string>;
}

export type ProviderBackupAction = "add" | "update" | "unchanged";
export const PROVIDER_BACKUP_ACTION = {
  add: "add",
  update: "update",
  unchanged: "unchanged",
} as const satisfies Readonly<Record<ProviderBackupAction, ProviderBackupAction>>;

/**
 * Merge provider records by id. Everything is validated before any row is
 * written, so one bad record refuses the whole batch. Archived tombstones
 * stay untouched and are a conflict, never silently resurrected.
 */
export function importProviderBackupRecords(
  value: unknown,
  options: {
    readonly dryRun?: boolean;
    readonly actor?: string;
    readonly allowedDefinitionIds?: ReadonlySet<string>;
  } = {},
  context: BackupImportContext,
):
  | { readonly ok: true; readonly changes: BackupChangeSet }
  | { readonly ok: false; readonly errors: BackupFieldError[] } {
  const errors: BackupFieldError[] = [];
  if (!Array.isArray(value)) {
    return { ok: false, errors: [{ path: "providers", message: "must be an array" }] };
  }

  type Planned = {
    action: ProviderBackupAction;
    record: ProviderBackupRecord;
    existing: ProviderRow | null;
    changedFields: string[];
  };
  const planned: Planned[] = [];
  const seen = new Set<string>();

  for (const [index, entry] of value.entries()) {
    const prefix = `providers[${index}]`;
    if (!isRecord(entry)) {
      errors.push({ path: prefix, message: "must be an object" });
      continue;
    }
    const allowedKeys = ["id", "kind", "implementation", "name", "enabled", "settings", "secrets"];
    for (const key of Object.keys(entry)) {
      if (!allowedKeys.includes(key)) {
        errors.push({ path: `${prefix}.${key}`, message: "is not a backup provider field" });
      }
    }

    const id = text(entry.id) ?? "";
    if (id.length === 0) errors.push({ path: `${prefix}.id`, message: "is required" });
    else if (id.length > PROVIDER_ID_MAX_LENGTH) {
      errors.push({ path: `${prefix}.id`, message: `must be at most ${PROVIDER_ID_MAX_LENGTH} characters` });
    } else if (!ID_PATTERN.test(id)) {
      errors.push({ path: `${prefix}.id`, message: "must be a kebab-case slug (a-z, 0-9, single hyphens)" });
    } else if (RESERVED_IDS.has(id)) {
      errors.push({ path: `${prefix}.id`, message: "is reserved by a provider sub-route" });
    } else if (seen.has(id)) {
      errors.push({ path: `${prefix}.id`, message: "is repeated in this backup" });
    }
    if (id.length > 0) seen.add(id);

    const kind = entry.kind;
    if (!isProviderKind(kind)) {
      errors.push({ path: `${prefix}.kind`, message: `must be one of ${["download-client", "site"].join(", ")}` });
    }
    const implementation = text(entry.implementation) ?? "";
    if (implementation.length === 0) {
      errors.push({ path: `${prefix}.implementation`, message: "is required" });
    }

    const descriptor =
      isProviderKind(kind) && implementation.length > 0
        ? implementationFor(kind, implementation)
        : null;
    if (descriptor === null && implementation.length > 0 && isProviderKind(kind)) {
      errors.push({
        path: `${prefix}.implementation`,
        message: `is not an implementation this build knows for ${kind}`,
      });
    }

    const name = text(entry.name) ?? "";
    if (name.length === 0) errors.push({ path: `${prefix}.name`, message: "is required" });
    else if (name.length > MAX_NAME_LENGTH) {
      errors.push({ path: `${prefix}.name`, message: `must be at most ${MAX_NAME_LENGTH} characters` });
    }

    if (typeof entry.enabled !== "boolean") {
      errors.push({ path: `${prefix}.enabled`, message: "must be a boolean" });
    }
    const enabled = entry.enabled === true;
    if (typeof entry.enabled === "boolean" && enabled && descriptor !== null && !descriptor.available) {
      errors.push({
        path: `${prefix}.enabled`,
        message: `${implementation} is unavailable (${descriptor.unavailableReason}); it must stay disabled`,
      });
    }

    let settings: Record<string, unknown> = {};
    let cleanedSecrets: Record<string, string> | null = null;
    if (descriptor !== null) {
      const fieldErrors: ProviderFieldError[] = [];
      settings = checkFields(descriptor, entry.settings, fieldErrors, options.allowedDefinitionIds);
      for (const error of fieldErrors) {
        errors.push({ path: `${prefix}.${error.field}`, message: error.message });
      }

      const suppliedSecrets: Record<string, string> = {};
      if (entry.secrets !== undefined && entry.secrets !== null) {
        if (!isRecord(entry.secrets)) {
          errors.push({ path: `${prefix}.secrets`, message: "must be an object" });
        } else {
          for (const [key, secretValue] of Object.entries(entry.secrets)) {
            if (typeof secretValue !== "string") {
              errors.push({ path: `${prefix}.secrets.${key}`, message: "must be a string" });
              continue;
            }
            if (secretValue.trim().length > 0) suppliedSecrets[key] = secretValue;
          }
        }
      }
      const secretErrors: ProviderFieldError[] = [];
      cleanedSecrets = checkSecrets(descriptor, suppliedSecrets, new Set(), settings, secretErrors);
      for (const error of secretErrors) {
        errors.push({ path: `${prefix}.${error.field}`, message: error.message });
      }
    }

    if (id.length === 0 || !isProviderKind(kind) || descriptor === null) continue;

    const existing = context.findRow(id);
    if (existing !== null && existing.archived_at !== null) {
      errors.push({
        path: `${prefix}.id`,
        message: `is an archived tombstone (${id}) and cannot be restored`,
      });
      continue;
    }
    if (
      existing !== null &&
      (existing.kind !== kind || existing.implementation !== implementation)
    ) {
      errors.push({
        path: `${prefix}.implementation`,
        message: `conflicts with existing provider ${id} (${existing.kind}/${existing.implementation}); archive it first`,
      });
      continue;
    }

    const record: ProviderBackupRecord = {
      id,
      kind,
      implementation,
      name,
      enabled,
      settings,
      secrets: cleanedSecrets ?? {},
    };
    if (existing === null) {
      planned.push({ action: PROVIDER_BACKUP_ACTION.add, record, existing, changedFields: [] });
      continue;
    }

    let existingSecrets: Record<string, string> = {};
    try {
      existingSecrets = context.decrypt(existing);
    } catch {
      existingSecrets = { __unreadable__: "1" };
    }
    const changedFields: string[] = [];
    if (existing.name !== record.name) changedFields.push("name");
    if ((existing.enabled === 1) !== record.enabled) changedFields.push("enabled");
    if (stableJson(parseObject(existing.settings_json, "settings_json")) !== stableJson(record.settings)) {
      changedFields.push("settings");
    }
    if (stableJson(existingSecrets) !== stableJson(record.secrets)) changedFields.push("secrets");
    planned.push({
      action:
        changedFields.length === 0
          ? PROVIDER_BACKUP_ACTION.unchanged
          : PROVIDER_BACKUP_ACTION.update,
      record,
      existing,
      changedFields,
    });
  }

  if (errors.length > 0) return { ok: false, errors };

  const added = planned
    .filter((entry) => entry.action === PROVIDER_BACKUP_ACTION.add)
    .map((entry) => entry.record.id);
  const changed = planned
    .filter((entry) => entry.action === PROVIDER_BACKUP_ACTION.update)
    .map((entry) => entry.record.id);
  const unchanged = planned
    .filter((entry) => entry.action === PROVIDER_BACKUP_ACTION.unchanged)
    .map((entry) => entry.record.id);
  if (options.dryRun === true) {
    return { ok: true, changes: { added, changed, unchanged, applied: [] } };
  }

  const writes = planned.filter((entry) => entry.action !== PROVIDER_BACKUP_ACTION.unchanged);
  if (writes.length === 0) {
    return { ok: true, changes: { added, changed, unchanged, applied: [] } };
  }

  const at = context.clock();
  const actor = options.actor ?? context.actor;
  inProviderTransaction((writer) => {
    for (const entry of writes) {
      const record = entry.record;
      const sealed = sealSecrets(context.box, record.id, record.secrets);
      if (entry.action === PROVIDER_BACKUP_ACTION.add) {
        writer.insert({
          id: record.id,
          kind: record.kind,
          implementation: record.implementation,
          name: record.name,
          enabled: record.enabled ? 1 : 0,
          settingsJson: JSON.stringify(record.settings),
          ...sealed,
          createdAt: at,
          updatedAt: at,
        } satisfies ProviderInsert);
        appendEvent({
          type: PROVIDER_EVENTS.created,
          actor,
          at,
          subjectKind: "provider",
          subjectId: record.id,
          payload: {
            providerId: record.id,
            kind: record.kind,
            implementation: record.implementation,
            name: record.name,
            enabled: record.enabled,
            source: "backup",
          },
        });
      } else {
        writer.update(record.id, {
          name: record.name,
          enabled: record.enabled ? 1 : 0,
          settingsJson: JSON.stringify(record.settings),
          ...sealed,
          updatedAt: at,
        } satisfies ProviderUpdate);
        appendEvent({
          type: PROVIDER_EVENTS.updated,
          actor,
          at,
          subjectKind: "provider",
          subjectId: record.id,
          payload: {
            providerId: record.id,
            kind: record.kind,
            implementation: record.implementation,
            changed: entry.changedFields,
            source: "backup",
          },
        });
      }
    }
  });

  return {
    ok: true,
    changes: { added, changed, unchanged, applied: [...added, ...changed] },
  };
}
