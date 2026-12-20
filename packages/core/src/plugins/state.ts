/**
 * Plugin lifecycle state, kept in a file rather than the database.
 *
 * The store is the one writer of the core's SQLite file, and plugin state is
 * not worth contesting it for: a small JSON file under the plugins directory is
 * enough. Every transition appends an event through `appendEvent`, so the
 * audit trail lives in the same append-only stream as decisions and settings
 * while the state itself stays a plain file.
 *
 * Activation is the gate. It re-reads the manifest from disk, hashes it, runs
 * the static analysis and refuses on any blocking finding. It also records the
 * hash so a later edit to `plugin.json` is visible as `modified` and requires
 * re-activation rather than silently changing the grants.
 */

import fs from "node:fs";
import path from "node:path";
import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { readJsonStoreFile } from "../fs/json-file.js";
import { analysePlugin, type Finding, type PluginAnalysis } from "./analysis.js";
import {
  BUNDLE_LIMITS,
  isSafePluginFolder,
  readBoundedPluginFile,
  sha256Hex,
} from "./bundle.js";
import {
  isPluginId,
  parseManifestJson,
  type PluginManifest,
} from "./manifest.js";
import { isWithinPluginRoot } from "./path.js";
import { isRecord } from "../json.js";
import { messageOf } from "../errors.js";

export interface PluginStateRecord {
  readonly id: string;
  readonly folder: string;
  readonly enabled: boolean;
  readonly installedAt: string;
  readonly installedBy: string;
  readonly activatedAt: string | null;
  readonly activatedBy: string | null;
  readonly manifestHash: string;
}

export interface PluginStateEntry extends PluginStateRecord {
  /** True when plugin.json no longer hashes to the recorded manifestHash. */
  readonly modified: boolean;
}

export interface InstallPluginInput {
  readonly id: string;
  readonly folder: string;
  readonly manifestHash: string;
  /** The actor; `installedBy` is accepted for a record-shaped call. */
  readonly actor?: string;
  readonly installedBy?: string;
  readonly at?: string;
  readonly installedAt?: string;
}

export interface PluginStateOptions {
  /** The plugins directory; state.json sits beside the plugin folders. */
  readonly dir: string;
}

export type PluginStateLocation = PluginStateOptions | string;

export interface PluginInspection {
  readonly record: PluginStateEntry;
  readonly manifest: PluginManifest | null;
  readonly analysis: PluginAnalysis;
}

export interface RemovalOptions {
  readonly force?: boolean;
}

const STATE_VERSION = 1;

interface StateFile {
  version: number;
  plugins: PluginStateRecord[];
}

export class PluginStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginStateError";
  }
}

export class PluginNotFoundError extends PluginStateError {
  constructor(id: string) {
    super(`plugin ${id} is not installed`);
    this.name = "PluginNotFoundError";
  }
}

export class PluginActivationError extends PluginStateError {
  readonly findings: Finding[];

  constructor(id: string, findings: Finding[]) {
    const blocking = findings.filter((entry) => entry.severity === "blocking");
    const named = blocking.map((entry) => entry.title).join("; ");
    super(`activation refused for ${id}: ${named.length > 0 ? named : "no findings named"}`);
    this.name = "PluginActivationError";
    this.findings = findings;
  }
}

function blockingFinding(id: string, title: string, detail: string): Finding {
  return { id, severity: "blocking", title, detail };
}

function failedAnalysis(id: string, title: string, detail: string): PluginAnalysis {
  return {
    findings: [blockingFinding(id, title, detail)],
    risk: "high",
    blocking: true,
    summary: [],
  };
}

type PluginStateAuditType =
  | typeof EVENT_TYPE.pluginInstalled
  | typeof EVENT_TYPE.pluginActivated
  | typeof EVENT_TYPE.pluginDeactivated
  | typeof EVENT_TYPE.pluginRemoved;

function emptyState(): StateFile {
  return { version: STATE_VERSION, plugins: [] };
}

export class PluginStateStore {
  private readonly dir: string;

  constructor(options: PluginStateLocation) {
    this.dir = path.resolve(typeof options === "string" ? options : options.dir);
  }

  get directory(): string {
    return this.dir;
  }

  get statePath(): string {
    return path.join(this.dir, "state.json");
  }

  list(): PluginStateEntry[] {
    return [...this.load().plugins]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((record) => this.entry(record));
  }

  get(id: string): PluginStateEntry | null {
    const record = this.load().plugins.find((entry) => entry.id === id);
    return record === undefined ? null : this.entry(record);
  }

  install(input: InstallPluginInput): PluginStateEntry {
    if (!isPluginId(input.id)) throw new PluginStateError(`${input.id}: not a plugin id`);
    if (!isSafePluginFolder(input.folder)) {
      throw new PluginStateError(`${input.folder}: not a safe plugin folder name`);
    }

    const actor = input.actor ?? input.installedBy;
    if (typeof actor !== "string" || actor.trim().length === 0) {
      throw new PluginStateError("install requires an actor");
    }

    const state = this.load();
    if (state.plugins.some((entry) => entry.id === input.id)) {
      throw new PluginStateError(`plugin ${input.id} is already installed`);
    }

    const record: PluginStateRecord = {
      id: input.id,
      folder: input.folder,
      enabled: false,
      installedAt: input.at ?? input.installedAt ?? new Date().toISOString(),
      installedBy: actor,
      activatedAt: null,
      activatedBy: null,
      manifestHash: input.manifestHash,
    };

    state.plugins.push(record);
    this.save(state);
    this.audit(EVENT_TYPE.pluginInstalled, actor, record, { folder: record.folder });
    return { ...record, modified: this.isModified(record) };
  }

  inspect(id: string): PluginInspection {
    const record = this.require(id);
    const manifestPath = path.join(this.folderPath(record), "plugin.json");

    let manifest: PluginManifest;
    try {
      manifest = parseManifestJson(readBoundedPluginFile(manifestPath).toString("utf8"));
    } catch (error) {
      const detail = messageOf(error);
      return {
        record,
        manifest: null,
        analysis: failedAnalysis("manifest-invalid", "Manifest is invalid", detail),
      };
    }

    const extras: Finding[] = [];
    const entryPath = path.resolve(this.folderPath(record), manifest.entry);
    if (!isWithinPluginRoot(this.folderPath(record), entryPath)) {
      extras.push(
        blockingFinding(
          "entry-escape",
          "Entry point escapes the plugin folder",
          `The manifest entry ${manifest.entry} resolves outside the plugin folder.`,
        ),
      );
    }

    let source = "";
    try {
      const stat = fs.statSync(entryPath);
      if (!stat.isFile()) {
        extras.push(
          blockingFinding(
            "entry-missing",
            "Entry point is not a file",
            `${manifest.entry} is not a regular file.`,
          ),
        );
      } else {
        // Trusting the install path to have bounded this file is a check that
        // lives in another module and another moment. Re-checking costs one
        // stat and means a hand-placed bundle cannot make an analysis read a
        // multi-gigabyte file into memory.
        if (fs.statSync(entryPath).size > BUNDLE_LIMITS.maxFileBytes) {
          extras.push(
            blockingFinding(
              "entry-too-large",
              "Entry point is too large",
              `${manifest.entry} is larger than ${BUNDLE_LIMITS.maxFileBytes} bytes.`,
            ),
          );
        } else {
          source = fs.readFileSync(entryPath, "utf8");
        }
      }
    } catch {
      extras.push(
        blockingFinding(
          "entry-missing",
          "Entry point is missing",
          `The manifest names ${manifest.entry}, but that file does not exist in the folder.`,
        ),
      );
    }

    const analysis = analysePlugin(manifest, source);
    if (extras.length === 0) return { record, manifest, analysis };

    const findings = [...extras, ...analysis.findings];
    return {
      record,
      manifest,
      analysis: {
        findings,
        blocking: true,
        risk: "high",
        summary: analysis.summary,
      },
    };
  }

  activate(id: string, actor: string): { plugin: PluginStateEntry; analysis: PluginAnalysis } {
    const inspection = this.inspect(id);
    const record = inspection.record;

    if (inspection.analysis.blocking) {
      throw new PluginActivationError(id, inspection.analysis.findings);
    }
    if (inspection.manifest === null) {
      throw new PluginActivationError(id, inspection.analysis.findings);
    }
    if (record.enabled && !record.modified) {
      return { plugin: record, analysis: inspection.analysis };
    }

    const manifestPath = path.join(this.folderPath(record), "plugin.json");
    const manifestHash = sha256Hex(readBoundedPluginFile(manifestPath));
    const now = new Date().toISOString();

    const state = this.load();
    const index = state.plugins.findIndex((entry) => entry.id === id);
    const previous = state.plugins[index];
    if (previous === undefined) throw new PluginNotFoundError(id);

    const activated: PluginStateRecord = {
      ...previous,
      enabled: true,
      activatedAt: now,
      activatedBy: actor,
      manifestHash,
    };
    state.plugins[index] = activated;
    this.save(state);
    this.audit(EVENT_TYPE.pluginActivated, actor, activated, { folder: activated.folder });

    return {
      plugin: { ...activated, modified: this.isModified(activated) },
      analysis: inspection.analysis,
    };
  }

  deactivate(id: string, actor: string): PluginStateEntry {
    const record = this.require(id);
    if (!record.enabled) return record;

    const state = this.load();
    const index = state.plugins.findIndex((entry) => entry.id === id);
    const previous = state.plugins[index];
    if (previous === undefined) throw new PluginNotFoundError(id);

    const deactivated: PluginStateRecord = {
      ...previous,
      enabled: false,
      activatedAt: null,
      activatedBy: null,
    };
    state.plugins[index] = deactivated;
    this.save(state);
    this.audit(EVENT_TYPE.pluginDeactivated, actor, deactivated, { folder: deactivated.folder });

    return { ...deactivated, modified: this.isModified(deactivated) };
  }

  remove(
    id: string,
    actor: string,
    options: RemovalOptions | boolean = {},
  ): PluginStateRecord {
    const record = this.require(id);
    const force = typeof options === "boolean" ? options : options.force === true;
    if (record.enabled && !force) {
      throw new PluginStateError(
        `plugin ${id} is active; deactivate it first or force removal`,
      );
    }

    const folderPath = this.folderPath(record);
    fs.rmSync(folderPath, { recursive: true, force: true });

    const state = this.load();
    state.plugins = state.plugins.filter((entry) => entry.id !== id);
    this.save(state);
    this.audit(EVENT_TYPE.pluginRemoved, actor, record, {
      folder: record.folder,
      forced: record.enabled,
    });

    return record;
  }

  private require(id: string): PluginStateEntry {
    const entry = this.get(id);
    if (entry === null) throw new PluginNotFoundError(id);
    return entry;
  }

  private entry(record: PluginStateRecord): PluginStateEntry {
    return { ...record, modified: this.isModified(record) };
  }

  private folderPath(record: PluginStateRecord): string {
    if (!isSafePluginFolder(record.folder)) {
      throw new PluginStateError(
        `state file names an unsafe folder for ${record.id}: ${record.folder}`,
      );
    }
    const folder = path.resolve(this.dir, record.folder);
    if (!isWithinPluginRoot(this.dir, folder) || folder === this.dir) {
      throw new PluginStateError(`state file points ${record.id} outside the plugins directory`);
    }
    try {
      const realRoot = fs.realpathSync(this.dir);
      const realFolder = fs.realpathSync(folder);
      if (!isWithinPluginRoot(realRoot, realFolder) || realFolder === realRoot) {
        throw new PluginStateError(
          `state file points ${record.id} through a symlink outside the plugins directory`,
        );
      }
    } catch (error) {
      if (error instanceof PluginStateError) throw error;
      // A missing folder is reported as `modified`; it is not a path escape.
    }
    return folder;
  }

  private isModified(record: PluginStateRecord): boolean {
    try {
      const manifest = readBoundedPluginFile(path.join(this.folderPath(record), "plugin.json"));
      return sha256Hex(manifest) !== record.manifestHash;
    } catch {
      // A missing, unreadable or oversized manifest is a change; it must not
      // keep reporting the record as intact.
      return true;
    }
  }

  private load(): StateFile {
    let raw: string;
    try {
      raw = readJsonStoreFile(this.statePath);
    } catch (error) {
      // A missing state file is a new install. A file that exists but cannot be
      // read (permissions, a symlink, a runaway size) is not: returning an
      // empty state would silently mark every installed plugin as absent.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw new PluginStateError(
        `${this.statePath} could not be read (${messageOf(error)})`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new PluginStateError(`${this.statePath} is not valid JSON`);
    }
    if (!isRecord(parsed) || parsed.version !== STATE_VERSION || !Array.isArray(parsed.plugins)) {
      throw new PluginStateError(`${this.statePath} is not a plugin state file`);
    }

    const plugins: PluginStateRecord[] = parsed.plugins.map((value) => {
      if (!isRecord(value)) throw new PluginStateError(`${this.statePath} has an invalid entry`);
      const {
        id,
        folder,
        enabled,
        installedAt,
        installedBy,
        activatedAt,
        activatedBy,
        manifestHash,
      } = value;
      if (
        typeof id !== "string" ||
        !isPluginId(id) ||
        typeof folder !== "string" ||
        !isSafePluginFolder(folder) ||
        typeof enabled !== "boolean" ||
        typeof installedAt !== "string" ||
        typeof installedBy !== "string" ||
        (activatedAt !== null && typeof activatedAt !== "string") ||
        (activatedBy !== null && typeof activatedBy !== "string") ||
        typeof manifestHash !== "string"
      ) {
        throw new PluginStateError(`${this.statePath} has an invalid entry`);
      }
      return {
        id,
        folder,
        enabled,
        installedAt,
        installedBy,
        activatedAt,
        activatedBy,
        manifestHash,
      };
    });

    return { version: STATE_VERSION, plugins };
  }

  private save(state: StateFile): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    fs.renameSync(temporary, this.statePath);
  }

  private audit(
    type: PluginStateAuditType,
    actor: string,
    record: PluginStateRecord,
    extra: Record<string, unknown>,
  ): void {
    appendEvent({
      type,
      actor,
      payload: {
        id: record.id,
        actor,
        manifestHash: record.manifestHash,
        ...extra,
      },
    });
  }
}
