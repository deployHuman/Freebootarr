/**
 * Backup merge for stored integration instances.
 *
 * Missing ids are left alone, ids in the backup update the matching row or are
 * added, and the environment fallback is never exported or overwritten.
 */

import type { BackupChangeSet, BackupFieldError } from "../backup/types.js";
import { messageOf } from "../errors.js";
import { inIntegrationTransaction, selectIntegration } from "../persist/integrations.js";
import type { SecretStore } from "../secrets/index.js";
import { ENV_INSTANCE_ID, parseInstance } from "./instance-fields.js";
import { decryptSecret } from "./instance-views.js";
import type { IntegrationInstance } from "./instance.js";

export interface StoredImportDeps {
  readonly box: SecretStore;
  readonly clock: () => string;
}

export type StoredImportResult =
  | { readonly ok: true; readonly changes: BackupChangeSet }
  | { readonly ok: false; readonly errors: BackupFieldError[] };

export function importStoredInstances(
  deps: StoredImportDeps,
  value: unknown,
  options: { readonly dryRun?: boolean } = {},
): StoredImportResult {
  if (!Array.isArray(value)) {
    return { ok: false, errors: [{ path: "integrations", message: "must be an array" }] };
  }
  const errors: BackupFieldError[] = [];
  const parsed: IntegrationInstance[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    try {
      const instance = parseInstance(entry, index);
      if (instance.id === ENV_INSTANCE_ID) {
        errors.push({
          path: `integrations[${index}].id`,
          message: "is reserved for the environment-provided Jellyfin fallback",
        });
        continue;
      }
      if (seen.has(instance.id)) {
        errors.push({
          path: `integrations[${index}].id`,
          message: `repeats integration id ${instance.id}`,
        });
        continue;
      }
      seen.add(instance.id);
      parsed.push(instance);
    } catch (error) {
      errors.push({
        path: `integrations[${index}]`,
        message: messageOf(error),
      });
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const added: string[] = [];
  const changed: string[] = [];
  const unchanged: string[] = [];
  const replacements = new Map<string, IntegrationInstance>();
  for (const incoming of parsed) {
    const currentRow = selectIntegration(incoming.id);
    if (currentRow === undefined) {
      added.push(incoming.id);
      replacements.set(incoming.id, incoming);
      continue;
    }
    if (currentRow.kind !== incoming.kind) {
      return {
        ok: false,
        errors: [
          {
            path: `integrations[${incoming.id}].kind`,
            message: `conflicts with existing integration ${incoming.id} (${currentRow.kind}); use another id`,
          },
        ],
      };
    }
    let currentApiKey: string | null = null;
    try {
      currentApiKey = decryptSecret(deps.box, currentRow);
    } catch {
      currentApiKey = null;
    }
    const next: IntegrationInstance = {
      ...incoming,
      createdAt: currentRow.created_at,
      createdBy: currentRow.created_by,
    };
    const same =
      currentRow.name === next.name &&
      currentRow.base_url === next.baseUrl &&
      currentApiKey === next.apiKey &&
      (currentRow.username ?? undefined) === next.username &&
      (currentRow.category ?? undefined) === next.category &&
      (currentRow.playlist_user_id ?? undefined) === next.playlistUserId &&
      (currentRow.enabled === 1) === next.enabled;
    if (same) {
      unchanged.push(incoming.id);
    } else {
      changed.push(incoming.id);
      replacements.set(incoming.id, next);
    }
  }

  if (options.dryRun === true) {
    return { ok: true, changes: { added, changed, unchanged, applied: [] } };
  }
  if (replacements.size === 0) {
    return { ok: true, changes: { added, changed, unchanged, applied: [] } };
  }

  inIntegrationTransaction((writes) => {
    for (const incoming of parsed) {
      const replacement = replacements.get(incoming.id);
      if (replacement === undefined) continue;
      const currentRow = selectIntegration(incoming.id);
      const secretEnvelope = deps.box.seal("integration", incoming.id, replacement.apiKey);
      if (currentRow === undefined) {
        writes.insert({
          id: replacement.id,
          kind: replacement.kind,
          name: replacement.name,
          baseUrl: replacement.baseUrl,
          username: replacement.username ?? null,
          category: replacement.category ?? null,
          playlistUserId: replacement.playlistUserId ?? null,
          enabled: replacement.enabled ? 1 : 0,
          secretEnvelope,
          createdBy: replacement.createdBy,
          createdAt: replacement.createdAt,
          updatedAt: replacement.createdAt,
        });
      } else {
        writes.update(replacement.id, {
          name: replacement.name,
          baseUrl: replacement.baseUrl,
          username: replacement.username ?? null,
          category: replacement.category ?? null,
          playlistUserId: replacement.playlistUserId ?? null,
          enabled: replacement.enabled ? 1 : 0,
          secretEnvelope,
          updatedAt: deps.clock(),
        });
      }
    }
  });
  return { ok: true, changes: { added, changed, unchanged, applied: [...added, ...changed] } };
}
