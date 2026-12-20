/**
 * Plugin administration: the state store, the analysis and the routes' data.
 *
 * The folder that a route acts on is always resolved through the state store,
 * never from the request path. A request carries an id that matches the
 * manifest id pattern; the store decides which folder that id owns. That is the
 * whole path-safety story for this module.
 */

import fs from "node:fs";
import path from "node:path";
import {
  analysePlugin,
  materialiseBundle,
  PluginActivationError,
  PluginBundleError,
  PluginManifestError,
  PluginNotFoundError,
  PluginStateError,
  PluginStateStore,
  readBoundedPluginFile,
  validateBundle,
  type Finding,
  type PluginAnalysis,
  type PluginManifest,
  type PluginStateEntry,
} from "@freebootarr/core";
import { HttpError } from "./http.js";
import { pluginsDir, scanPlugins, type DiscoveredPlugin } from "./plugins.js";

export interface PluginGrants {
  network: string[];
  readPaths: string[];
  writePaths: string[];
  secrets: string[];
  events: string[];
}

export interface FindingSummary {
  id: string;
  severity: Finding["severity"];
  title: string;
}

export interface PluginAdminEntry extends DiscoveredPlugin {
  /** False for a folder scanned from disk that the state store does not know. */
  installed: boolean;
  enabled: boolean;
  modified: boolean;
  risk: PluginAnalysis["risk"] | null;
  blocking: boolean;
  findings: FindingSummary[];
  grants: PluginGrants;
}

export interface PluginAnalysisView {
  id: string;
  folder: string;
  enabled: boolean;
  modified: boolean;
  manifest: PluginManifest | null;
  analysis: PluginAnalysis;
}

export interface InstallResult {
  plugin: PluginStateEntry;
  analysis: PluginAnalysis;
}

/**
 * What `validate` answers: the analysis `install` would run, and nothing else.
 * `folder` is where the bundle *would* land, `installed` says whether that id is
 * already present, so a caller can warn before an install replaces it.
 */
export interface ValidateResult {
  folder: string;
  installed: boolean;
  manifest: PluginManifest;
  analysis: PluginAnalysis;
}

function emptyGrants(): PluginGrants {
  return { network: [], readPaths: [], writePaths: [], secrets: [], events: [] };
}

function grantsOf(manifest: PluginManifest): PluginGrants {
  const { network, readPaths, writePaths, secrets, events } = manifest.capabilities;
  return {
    network: [...network],
    readPaths: [...readPaths],
    writePaths: [...writePaths],
    secrets: [...secrets],
    events: [...events],
  };
}

function summaries(findings: readonly Finding[]): FindingSummary[] {
  return findings.map((finding) => ({
    id: finding.id,
    severity: finding.severity,
    title: finding.title,
  }));
}

function sourceOf(
  folderPath: string,
  entry: string,
): { source: string; refusal: Finding | null } {
  const target = path.resolve(folderPath, entry);
  const relative = path.relative(folderPath, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return {
      source: "",
      refusal: {
        id: "source-outside-folder",
        severity: "blocking",
        title: "Entry source is outside the plugin folder",
        detail: `${entry} resolves outside the bundle; nothing was read`,
      },
    };
  }
  try {
    return { source: readBoundedPluginFile(target).toString("utf8"), refusal: null };
  } catch (error) {
    return {
      source: "",
      refusal: {
        id: "source-unreadable",
        severity: "blocking",
        title: "Entry source could not be read",
        detail: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/** Analysis plus the source-read refusal, when there was one. */
function analyseWithSource(
  manifest: PluginManifest,
  read: { source: string; refusal: Finding | null },
): PluginAnalysis {
  const analysis = analysePlugin(manifest, read.source);
  if (read.refusal === null) return analysis;
  return {
    ...analysis,
    risk: "high",
    blocking: true,
    findings: [read.refusal, ...analysis.findings],
  };
}

/** Map a core plugin error to the HTTP status the API declares. */
export function pluginHttpError(error: unknown): HttpError | null {
  if (error instanceof PluginActivationError) {
    return new HttpError(400, error.message, {
      findings: error.findings.filter((finding) => finding.severity === "blocking"),
    });
  }
  if (error instanceof PluginBundleError) {
    return new HttpError(400, error.message, { path: error.path });
  }
  if (error instanceof PluginNotFoundError) {
    return new HttpError(404, error.message);
  }
  if (error instanceof PluginManifestError) {
    return new HttpError(400, error.message);
  }
  if (error instanceof PluginStateError) {
    return new HttpError(400, error.message);
  }
  return null;
}

export class PluginAdmin {
  readonly dir: string;
  readonly store: PluginStateStore;

  constructor(options: { dir?: string } = {}) {
    this.dir = options.dir ?? pluginsDir();
    this.store = new PluginStateStore({ dir: this.dir });
  }

  list(): PluginAdminEntry[] {
    const records = new Map(this.store.list().map((entry) => [entry.folder, entry]));

    return scanPlugins(this.dir).map((plugin) => {
      const record = records.get(plugin.folder);
      const base = {
        ...plugin,
        installed: record !== undefined,
        enabled: record?.enabled ?? false,
        modified: record?.modified ?? false,
      };

      if (plugin.manifest === null) {
        return {
          ...base,
          risk: null,
          blocking: true,
          findings: [{ id: "manifest-invalid", severity: "blocking", title: "Manifest is invalid" }],
          grants: emptyGrants(),
        } satisfies PluginAdminEntry;
      }

      const analysis = analyseWithSource(
        plugin.manifest,
        sourceOf(path.join(this.dir, plugin.folder), plugin.manifest.entry),
      );

      return {
        ...base,
        risk: analysis.risk,
        blocking: analysis.blocking,
        findings: summaries(analysis.findings),
        grants: grantsOf(plugin.manifest),
      } satisfies PluginAdminEntry;
    });
  }

  /**
   * Analyse a bundle without installing it.
   *
   * The same validation and the same findings `install` produces, with no
   * folder written: `validateBundle` is pure, so this cannot leave a bundle
   * behind or race an install. It is what `plugins validate` calls, and it is
   * the one place a bundle's analysis can be read before deciding to keep it.
   */
  validate(files: unknown, folder?: unknown): ValidateResult {
    const bundle: { files: Record<string, string>; folder?: string } = {
      files: files as Record<string, string>,
      ...(typeof folder === "string" ? { folder } : {}),
    };
    const validated = validateBundle(bundle);
    return {
      folder: validated.folder,
      installed: this.store.get(validated.manifest.id) !== null,
      manifest: validated.manifest,
      analysis: analysePlugin(validated.manifest, validated.manifestSource),
    };
  }

  install(files: unknown, actor: string, folder?: unknown): InstallResult {
    const bundle: { files: Record<string, string>; folder?: string } = {
      files: files as Record<string, string>,
      ...(typeof folder === "string" ? { folder } : {}),
    };

    const materialised = materialiseBundle(bundle, { dir: this.dir, overwrite: false });
    const source = (files as Record<string, string> | null)?.[materialised.manifest.entry] ?? "";
    const analysis = analysePlugin(materialised.manifest, source);

    let plugin: PluginStateEntry;
    try {
      plugin = this.store.install({
        id: materialised.manifest.id,
        folder: materialised.folder,
        manifestHash: materialised.manifestHash,
        actor,
      });
    } catch (error) {
      // Remove the folder only when the state does not point at it: a duplicate
      // id under another folder is an orphan, while a state write that succeeded
      // before a later audit failure must keep its files.
      const record = this.store.get(materialised.manifest.id);
      if (record === null || record.folder !== materialised.folder) {
        fs.rmSync(materialised.dir, { recursive: true, force: true });
      }
      throw error;
    }

    return { plugin, analysis };
  }

  activate(id: string, actor: string): InstallResult {
    return this.store.activate(id, actor);
  }

  deactivate(id: string, actor: string): PluginStateEntry {
    return this.store.deactivate(id, actor);
  }

  remove(id: string, actor: string, force: boolean): { id: string; folder: string; forced: boolean } {
    const record = this.store.remove(id, actor, { force });
    return { id: record.id, folder: record.folder, forced: record.enabled };
  }

  analysisOf(id: string): PluginAnalysisView {
    if (this.store.get(id) !== null) {
      const inspection = this.store.inspect(id);
      return {
        id: inspection.record.id,
        folder: inspection.record.folder,
        enabled: inspection.record.enabled,
        modified: inspection.record.modified,
        manifest: inspection.manifest,
        analysis: inspection.analysis,
      };
    }

    // A folder dropped into the plugins directory by hand has no state record
    // yet. The review panel can still analyse it; the folder comes from the
    // scan, never from the request string.
    const discovered = scanPlugins(this.dir).find((plugin) => plugin.manifest?.id === id);
    if (discovered === undefined || discovered.manifest === null) {
      throw new PluginNotFoundError(id);
    }

    return {
      id,
      folder: discovered.folder,
      enabled: false,
      modified: false,
      manifest: discovered.manifest,
      analysis: analyseWithSource(
        discovered.manifest,
        sourceOf(path.join(this.dir, discovered.folder), discovered.manifest.entry),
      ),
    };
  }
}
