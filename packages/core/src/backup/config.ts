/**
 * Encrypted configuration backup: every stored setting override (including
 * write-only secrets), provider rows, stored integrations and site
 * definitions. Media files and the database itself are not part of this level.
 *
 * Applying is a merge by key or id and leaves records absent from the backup
 * alone. Everything is validated before the first write; a dry run uses the
 * same validation and writes nothing.
 */

import { isRecord } from "../json.js";
import {
  listDefinitions,
  saveDefinition,
  type DefinitionStoreOptions,
} from "../indexers/definition/store.js";
import { validateDefinition } from "../indexers/definition/validate.js";
import type { IndexerDefinition } from "../indexers/definition/types.js";
import type { IntegrationConfigStore, IntegrationInstance } from "../integrations/instance.js";
import type { ProviderBackupRecord, ProviderStore } from "../registry/store.js";
import { overrideMap } from "../settings.js";
import {
  applySettingsDocument,
  SETTINGS_DOCUMENT_FORMAT,
  SETTINGS_DOCUMENT_VERSION,
  type SettingsDocumentError,
} from "../settings/transfer.js";
import {
  decryptBackupJson,
  encryptBackupJson,
  type EncryptedBackupDocument,
} from "./crypto.js";
import {
  emptyChangeSet,
  type BackupChangeSet,
  type BackupFieldError,
  type BackupImportReport,
} from "./types.js";

export const CONFIGURATION_PAYLOAD_FORMAT = "freebootarr.configuration";
export const CONFIGURATION_PAYLOAD_VERSION = 1;

export interface ConfigurationBackupStores {
  readonly providers: ProviderStore;
  readonly integrations: IntegrationConfigStore;
  readonly definitions?: DefinitionStoreOptions;
}

export interface ConfigurationBackupPayload {
  readonly format: typeof CONFIGURATION_PAYLOAD_FORMAT;
  readonly version: typeof CONFIGURATION_PAYLOAD_VERSION;
  readonly exportedAt: string;
  readonly settings: Record<string, unknown>;
  readonly providers: ProviderBackupRecord[];
  readonly integrations: IntegrationInstance[];
  readonly definitions: IndexerDefinition[];
  readonly warnings: string[];
}

/** Recursively key-sorted JSON, for comparing validated configuration documents. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function exportConfigurationPayload(
  stores: ConfigurationBackupStores,
  now: Date = new Date(),
): ConfigurationBackupPayload {
  const overrides = overrideMap();
  const settings: Record<string, unknown> = {};
  for (const key of [...overrides.keys()].sort()) settings[key] = overrides.get(key);

  const warnings: string[] = [];
  const definitionListing = listDefinitions(stores.definitions);
  if (definitionListing.broken.length > 0) {
    warnings.push(
      `${definitionListing.broken.length} stored site definition file(s) do not validate and were not included in this backup.`,
    );
  }
  if (stores.integrations.list().some((instance) => instance.source === "env")) {
    warnings.push(
      "The environment-provided Jellyfin fallback (JELLYFIN_URL and JELLYFIN_API_KEY) is not included; keep those variables in the deployment.",
    );
  }

  return {
    format: CONFIGURATION_PAYLOAD_FORMAT,
    version: CONFIGURATION_PAYLOAD_VERSION,
    exportedAt: now.toISOString(),
    settings,
    providers: stores.providers.exportBackupRecords(),
    integrations: stores.integrations.exportStoredInstances(),
    definitions: definitionListing.definitions.map((entry) => entry.definition),
    warnings,
  };
}

export async function exportConfigurationBackup(
  stores: ConfigurationBackupStores,
  passphrase: string,
  now: Date = new Date(),
): Promise<EncryptedBackupDocument> {
  const payload = exportConfigurationPayload(stores, now);
  return encryptBackupJson(payload, passphrase, now);
}

interface ParsedConfigurationPayload {
  readonly format: string;
  readonly exportedAt: string;
  readonly settings: Record<string, unknown>;
  readonly providers: unknown[];
  readonly integrations: unknown[];
  readonly definitions: unknown[];
  readonly warnings: string[];
}

function parseConfigurationPayload(
  value: unknown,
): { ok: true; payload: ParsedConfigurationPayload } | { ok: false; errors: BackupFieldError[] } {
  if (!isRecord(value)) {
    return { ok: false, errors: [{ path: "document", message: "must be an object" }] };
  }
  if (value.format !== CONFIGURATION_PAYLOAD_FORMAT) {
    return {
      ok: false,
      errors: [{ path: "format", message: `must be "${CONFIGURATION_PAYLOAD_FORMAT}"` }],
    };
  }
  if (typeof value.version !== "number" || !Number.isInteger(value.version) || value.version < 1) {
    return { ok: false, errors: [{ path: "version", message: "must be a positive integer" }] };
  }
  if (value.version > CONFIGURATION_PAYLOAD_VERSION) {
    return {
      ok: false,
      errors: [
        {
          path: "version",
          message: `was written by a newer build (${value.version}); this build reads ${CONFIGURATION_PAYLOAD_VERSION}`,
        },
      ],
    };
  }
  const errors: BackupFieldError[] = [];
  if (!isRecord(value.settings)) {
    errors.push({ path: "settings", message: "must be an object of setting key to value" });
  }
  if (!Array.isArray(value.providers)) errors.push({ path: "providers", message: "must be an array" });
  if (!Array.isArray(value.integrations)) {
    errors.push({ path: "integrations", message: "must be an array" });
  }
  if (!Array.isArray(value.definitions)) errors.push({ path: "definitions", message: "must be an array" });
  if (errors.length > 0) return { ok: false, errors };

  const warnings: string[] = [];
  if (value.warnings !== undefined) {
    if (!Array.isArray(value.warnings) || value.warnings.some((entry) => typeof entry !== "string")) {
      return { ok: false, errors: [{ path: "warnings", message: "must be an array of strings" }] };
    }
    warnings.push(...(value.warnings as string[]));
  }

  return {
    ok: true,
    payload: {
      format: CONFIGURATION_PAYLOAD_FORMAT,
      exportedAt: typeof value.exportedAt === "string" ? value.exportedAt : "",
      settings: value.settings as Record<string, unknown>,
      providers: value.providers as unknown[],
      integrations: value.integrations as unknown[],
      definitions: value.definitions as unknown[],
      warnings,
    },
  };
}

function mapSettingsErrors(errors: readonly SettingsDocumentError[]): BackupFieldError[] {
  return errors.map((error) => ({ path: `settings.${error.path}`, message: error.message }));
}

function definitionChanges(
  incoming: readonly { definition: IndexerDefinition; index: number }[],
  stores: ConfigurationBackupStores,
): BackupChangeSet {
  const current = new Map(
    listDefinitions(stores.definitions).definitions.map((entry) => [entry.definition.id, entry.definition]),
  );
  const added: string[] = [];
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const { definition } of incoming) {
    const existing = current.get(definition.id);
    if (existing === undefined) added.push(definition.id);
    else if (canonicalJson(existing) === canonicalJson(definition)) unchanged.push(definition.id);
    else changed.push(definition.id);
  }
  return { added, changed, unchanged, applied: [] };
}

export async function importConfigurationBackup(
  document: unknown,
  passphrase: unknown,
  stores: ConfigurationBackupStores,
  options: { readonly dryRun?: boolean; readonly actor?: string } = {},
): Promise<
  | { readonly ok: true; readonly report: BackupImportReport }
  | { readonly ok: false; readonly errors: BackupFieldError[] }
> {
  const decrypted = await decryptBackupJson(document, passphrase);
  const parsed = parseConfigurationPayload(decrypted);
  if (!parsed.ok) return parsed;
  const payload = parsed.payload;
  const actor = options.actor ?? "system";
  const errors: BackupFieldError[] = [];

  // Settings: the same planner the settings routes use, including write-only keys.
  const settingsDocument = {
    format: SETTINGS_DOCUMENT_FORMAT,
    version: SETTINGS_DOCUMENT_VERSION,
    exportedAt: payload.exportedAt,
    settings: payload.settings,
  };
  const settingsPreview = applySettingsDocument(settingsDocument, actor, { dryRun: true });
  if (!settingsPreview.ok) {
    errors.push(...mapSettingsErrors(settingsPreview.errors));
  }

  // Definitions are validated first; providers may name a definition that is
  // arriving in the same backup, so those ids count as known during preview.
  const validatedDefinitions: { definition: IndexerDefinition; index: number }[] = [];
  const seenDefinitionIds = new Set<string>();
  for (const [index, entry] of payload.definitions.entries()) {
    const validated = validateDefinition(entry);
    if (!validated.ok) {
      for (const refusal of validated.errors) {
        errors.push({
          path: `definitions[${index}]${refusal.field === "" ? "" : `.${refusal.field}`}`,
          message: refusal.message,
        });
      }
      continue;
    }
    if (seenDefinitionIds.has(validated.definition.id)) {
      errors.push({
        path: `definitions[${index}].id`,
        message: `repeats definition id ${validated.definition.id}`,
      });
      continue;
    }
    seenDefinitionIds.add(validated.definition.id);
    validatedDefinitions.push({ definition: validated.definition, index });
  }
  const definitionsChanges = definitionChanges(validatedDefinitions, stores);

  const allowedDefinitionIds = new Set([
    ...listDefinitions(stores.definitions).definitions.map((entry) => entry.definition.id),
    ...seenDefinitionIds,
  ]);
  const providersPreview = stores.providers.importBackupRecords(payload.providers, {
    dryRun: true,
    actor,
    allowedDefinitionIds,
  });
  if (!providersPreview.ok) errors.push(...providersPreview.errors);

  const integrationsPreview = stores.integrations.importStoredInstances(payload.integrations, {
    dryRun: true,
  });
  if (!integrationsPreview.ok) errors.push(...integrationsPreview.errors);

  if (errors.length > 0) return { ok: false, errors };

  const warnings = [...payload.warnings];
  if (options.dryRun === true) {
    return {
      ok: true,
      report: {
        dryRun: true,
        level: "configuration",
        settings: {
          added: settingsPreview.ok ? [...settingsPreview.result.added] : [],
          changed: settingsPreview.ok ? [...settingsPreview.result.changed] : [],
          unchanged: settingsPreview.ok ? [...settingsPreview.result.unchanged] : [],
          applied: [],
        },
        providers: providersPreview.ok ? providersPreview.changes : emptyChangeSet(),
        integrations: integrationsPreview.ok ? integrationsPreview.changes : emptyChangeSet(),
        definitions: definitionsChanges,
        warnings,
      },
    };
  }

  // The previews above passed, so each write should succeed. Definitions go
  // first because provider settings may name them.
  for (const { definition, index } of validatedDefinitions) {
    const id = definition.id;
    if (
      !definitionsChanges.added.includes(id) &&
      !definitionsChanges.changed.includes(id)
    ) {
      continue;
    }
    const saved = saveDefinition(definition, stores.definitions);
    if (!saved.ok) {
      return {
        ok: false,
        errors: saved.errors.map((refusal) => ({
          path: `definitions[${index}]${refusal.field === "" ? "" : `.${refusal.field}`}`,
          message: refusal.message,
        })),
      };
    }
  }

  const settingsApplied = applySettingsDocument(settingsDocument, actor, { dryRun: false });
  if (!settingsApplied.ok) return { ok: false, errors: mapSettingsErrors(settingsApplied.errors) };

  const providersApplied = stores.providers.importBackupRecords(payload.providers, {
    dryRun: false,
    actor,
    allowedDefinitionIds,
  });
  if (!providersApplied.ok) return { ok: false, errors: providersApplied.errors };

  const integrationsApplied = stores.integrations.importStoredInstances(payload.integrations, {
    dryRun: false,
  });
  if (!integrationsApplied.ok) return { ok: false, errors: integrationsApplied.errors };

  return {
    ok: true,
    report: {
      dryRun: false,
      level: "configuration",
      settings: {
        added: [...settingsApplied.result.added],
        changed: [...settingsApplied.result.changed],
        unchanged: [...settingsApplied.result.unchanged],
        applied: [...settingsApplied.result.applied],
      },
      providers: providersApplied.changes,
      integrations: integrationsApplied.changes,
      definitions: {
        ...definitionsChanges,
        applied: [...definitionsChanges.added, ...definitionsChanges.changed],
      },
      warnings,
    },
  };
}
