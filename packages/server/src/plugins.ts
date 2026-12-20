/**
 * Discovered plugin folders and their manifest status.
 *
 * This reads manifests only. Nothing is launched: the host is a separate
 * milestone, and a page that pretended otherwise would be the kind of lie this
 * project exists to avoid.
 */

import fs from "node:fs";
import path from "node:path";
import {
  CORE_API,
  parseManifestJson,
  PluginManifestError,
  readBoundedPluginFile,
  type PluginManifest,
} from "@freebootarr/core";
import { stateDir } from "@freebootarr/core";

export interface DiscoveredPlugin {
  folder: string;
  manifestPath: string;
  status: "valid" | "incompatible" | "invalid";
  manifest: PluginManifest | null;
  error: string | null;
}

export function pluginsDir(): string {
  return process.env.FREEBOOTARR_PLUGINS_DIR ?? path.join(stateDir(), "plugins");
}

export function scanPlugins(directory: string = pluginsDir()): DiscoveredPlugin[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const found: DiscoveredPlugin[] = [];

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;

    const manifestPath = path.join(directory, entry.name, "plugin.json");
    if (!fs.existsSync(manifestPath)) continue;

    try {
      const manifest = parseManifestJson(readBoundedPluginFile(manifestPath).toString("utf8"));
      const compatible = manifest.coreApi === CORE_API;
      found.push({
        folder: entry.name,
        manifestPath,
        status: compatible ? "valid" : "incompatible",
        manifest,
        error: compatible
          ? null
          : `targets core API ${manifest.coreApi}; this core speaks ${CORE_API}`,
      });
    } catch (error) {
      found.push({
        folder: entry.name,
        manifestPath,
        status: "invalid",
        manifest: null,
        error:
          error instanceof PluginManifestError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error),
      });
    }
  }

  return found;
}
