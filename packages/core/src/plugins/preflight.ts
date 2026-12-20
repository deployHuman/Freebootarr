/**
 * The launch preflight: a state record turned into a verified entry point.
 *
 * The state store names a folder and a manifest hash. This module decides that
 * the folder still sits inside the plugins directory, that `plugin.json` still
 * hashes to the activated record, that the manifest is compatible and
 * policy-shaped, and that the entry file exists and stays inside the folder.
 * It reads the filesystem but never spawns anything.
 *
 * It returns a refusal arm instead of throwing the host's error, so the module
 * never imports the supervisor: recording a refusal is the caller's job.
 */

import fs from "node:fs";
import path from "node:path";

import { isAdapterKind } from "./bind.js";
import { isSafePluginFolder, readBoundedPluginFile, sha256Hex } from "./bundle.js";
import {
  assertCompatible,
  isPolicyKind,
  parseManifestJson,
  type PluginManifest,
} from "./manifest.js";
import type { PluginStateEntry } from "./state.js";
import { isWithinPluginRoot } from "./path.js";
import { messageOf } from "../errors.js";

/** What a preflight can refuse; every code is a `PluginFailureCode` too. */
export type PreflightFailureCode =
  | "not-installed"
  | "not-active"
  | "modified"
  | "manifest-invalid"
  | "core-api-mismatch"
  | "identity-mismatch"
  | "unsupported-kind"
  | "entry-missing";

/** The lookup half of the lifecycle store; `PluginHostStateSource` satisfies it. */
export interface PluginStateLookup {
  get(id: string): PluginStateEntry | null;
}

export type PreflightOutcome =
  | {
      readonly ok: true;
      readonly folder: string;
      readonly manifest: PluginManifest;
      readonly entryPath: string;
    }
  | {
      readonly ok: false;
      readonly code: PreflightFailureCode;
      readonly reason: string;
    };

function failure(
  code: PreflightFailureCode,
  reason: string,
): {
  readonly ok: false;
  readonly code: PreflightFailureCode;
  readonly reason: string;
} {
  return { ok: false, code, reason };
}

/** Verifies that a state record names a launchable plugin and its entry file. */
export function preflightPlugin(
  id: string,
  state: PluginStateLookup,
  pluginsDir: string,
): PreflightOutcome {
  const entry = state.get(id);
  if (entry === null) return failure("not-installed", "is not installed");
  if (!entry.enabled) {
    return failure("not-active", "is not active; activate it before starting");
  }
  if (entry.modified) {
    return failure("modified", "plugin.json changed after activation; activate it again");
  }

  const folder = folderPath(entry, pluginsDir);
  if (!folder.ok) return folder;
  const manifestPath = path.join(folder.folder, "plugin.json");

  let source: Buffer;
  try {
    source = readBoundedPluginFile(manifestPath);
  } catch {
    return failure("manifest-invalid", "plugin.json could not be read");
  }
  if (sha256Hex(source) !== entry.manifestHash) {
    return failure("modified", "plugin.json no longer matches the activated hash");
  }

  let manifest: PluginManifest;
  try {
    manifest = parseManifestJson(source.toString("utf8"));
  } catch (error) {
    return failure("manifest-invalid", messageOf(error));
  }

  try {
    assertCompatible(manifest);
  } catch (error) {
    return failure("core-api-mismatch", messageOf(error));
  }
  if (manifest.id !== id) {
    return failure(
      "identity-mismatch",
      `plugin.json declares ${manifest.id}; the state record names ${id}`,
    );
  }
  if (manifest.kinds.some(isAdapterKind)) {
    return failure(
      "unsupported-kind",
      `declares ${manifest.kinds.join(", ")}; this host launches rater, scorer and validator plugins only`,
    );
  }
  if (!manifest.kinds.some(isPolicyKind)) {
    return failure(
      "unsupported-kind",
      `declares no policy kind (rater, scorer or validator), so it contributes nothing this host can register`,
    );
  }

  const entryPath = path.resolve(folder.folder, manifest.entry);
  if (!isWithinPluginRoot(folder.folder, entryPath) || entryPath === folder.folder) {
    return failure("manifest-invalid", `entry ${manifest.entry} escapes the plugin folder`);
  }
  let isFile: boolean;
  try {
    isFile = fs.statSync(entryPath).isFile();
  } catch {
    return failure("entry-missing", `${manifest.entry} does not exist in the plugin folder`);
  }
  if (!isFile) {
    return failure("entry-missing", `${manifest.entry} is not a regular file`);
  }

  return { ok: true, folder: folder.folder, manifest, entryPath };
}

type FolderOutcome =
  | { readonly ok: true; readonly folder: string }
  | {
      readonly ok: false;
      readonly code: PreflightFailureCode;
      readonly reason: string;
    };

function folderPath(entry: PluginStateEntry, pluginsDir: string): FolderOutcome {
  if (!isSafePluginFolder(entry.folder)) {
    return failure("modified", `state names an unsafe folder: ${entry.folder}`);
  }

  const folder = path.resolve(pluginsDir, entry.folder);
  if (!isWithinPluginRoot(pluginsDir, folder) || folder === pluginsDir) {
    return failure("modified", "state points outside the plugins directory");
  }

  try {
    const realRoot = fs.realpathSync(pluginsDir);
    const realFolder = fs.realpathSync(folder);
    if (!isWithinPluginRoot(realRoot, realFolder) || realFolder === realRoot) {
      return failure("modified", "plugin folder resolves outside the plugins directory");
    }
  } catch {
    return failure("modified", "plugin folder is missing");
  }

  return { ok: true, folder };
}
