/**
 * One-time import of the pre-SQLite `integrations.json` document.
 *
 * An unreadable or corrupt document refuses to start rather than silently
 * forgetting configured instances; a missing file is the normal fresh install.
 */

import fs from "node:fs";
import path from "node:path";
import { errnoOf, messageOf } from "../errors.js";
import { readJsonStoreFile } from "../fs/json-file.js";
import { isRecord } from "../json.js";
import { inIntegrationTransaction, selectIntegrations } from "../persist/integrations.js";
import type { SecretStore } from "../secrets/index.js";
import { FILE_VERSION, parseInstance } from "./instance-fields.js";
import type { IntegrationInstance } from "./instance.js";

export interface LegacyImportDeps {
  readonly legacyFile: string | null;
  readonly box: SecretStore;
}

export function importLegacyFile({ legacyFile, box }: LegacyImportDeps): void {
  const file = legacyFile;
  if (file === null) return;
  let text: string;
  try {
    text = readJsonStoreFile(file);
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return;
    throw new Error(
      `integration config ${file} could not be read (${messageOf(error)}); ` +
        "refusing to start rather than silently forgetting configured instances",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(
      `integration config ${file} is corrupt: ${messageOf(error)}; ` +
        "refusing to start rather than silently forgetting configured instances",
    );
  }

  let instances: IntegrationInstance[];
  try {
    if (!isRecord(parsed)) throw new TypeError("the file must contain an object");
    if (parsed.version !== FILE_VERSION) {
      throw new TypeError(`unsupported version ${String(parsed.version)}`);
    }
    if (!Array.isArray(parsed.instances)) throw new TypeError("instances must be an array");
    instances = parsed.instances.map((entry, index) => parseInstance(entry, index));
    const ids = new Set<string>();
    for (const instance of instances) {
      if (ids.has(instance.id)) throw new TypeError(`instances repeat id ${instance.id}`);
      ids.add(instance.id);
    }
  } catch (error) {
    throw new Error(
      `integration config ${file} is corrupt: ${messageOf(error)}; ` +
        "refusing to start rather than silently forgetting configured instances",
    );
  }

  const existing = new Set(selectIntegrations().map((row) => row.id));
  const missing = instances.filter((instance) => !existing.has(instance.id));
  if (missing.length > 0) {
    inIntegrationTransaction((writes) => {
      for (const instance of missing) {
        writes.insert({
          id: instance.id,
          kind: instance.kind,
          name: instance.name,
          baseUrl: instance.baseUrl,
          username: instance.username ?? null,
          category: instance.category ?? null,
          playlistUserId: instance.playlistUserId ?? null,
          enabled: instance.enabled ? 1 : 0,
          secretEnvelope: box.seal("integration", instance.id, instance.apiKey),
          createdBy: instance.createdBy,
          createdAt: instance.createdAt,
          updatedAt: instance.createdAt,
        });
      }
    });
  }

  fs.unlinkSync(file);
  try {
    fs.rmdirSync(path.dirname(file));
  } catch {
    // The directory is shared or already absent; removing the file is what matters.
  }
}
