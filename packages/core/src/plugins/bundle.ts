/**
 * Validating and materialising an uploaded plugin bundle.
 *
 * A bundle is data: a map of relative path to text content plus an optional
 * folder name. Nothing in it is executed here. The rules are deliberately
 * boring and strict, because the folder a plugin lands in becomes a path the
 * state store and the future host resolve:
 *
 * - every path is relative, uses forward slashes and stays inside the folder;
 * - the bundle has a bounded file count and byte size;
 * - `plugin.json` exists at the root and parses strictly;
 * - the target folder is never overwritten unless the caller says so;
 * - files are staged in a temporary directory and renamed into place, so a
 *   failure half-way never leaves a plugin folder that looks installed.
 *
 * The per-file bound also governs reads of an installed folder: the state
 * store, the scan and the preflight all go through `readBoundedPluginFile`.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseManifestJson, type PluginManifest } from "./manifest.js";
import { isWithinPluginRoot } from "./path.js";
import { isRecord } from "../json.js";

export const BUNDLE_LIMITS = {
  maxFiles: 50,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 1024 * 1024,
} as const;

const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;

/** True for a folder name that cannot traverse out of the plugins directory. */
export function isSafePluginFolder(value: string): boolean {
  return FOLDER.test(value);
}

export class PluginBundleError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "PluginBundleError";
    this.path = path;
  }
}

export interface PluginBundle {
  /** Relative path to text content: `plugin.json`, `main.js`, `lib/x.js`. */
  readonly files: Record<string, string>;
  /** Target folder; defaults to the manifest id. */
  readonly folder?: string;
}

export interface PluginBundleFile {
  readonly path: string;
  readonly content: string;
  readonly bytes: number;
}

export interface ValidatedBundle {
  readonly files: PluginBundleFile[];
  readonly manifest: PluginManifest;
  readonly manifestSource: string;
  readonly folder: string;
  readonly manifestHash: string;
}

export interface MaterialiseOptions {
  /** The plugins directory the bundle lands in. */
  readonly dir: string;
  /** Replace an existing folder. Off by default. */
  readonly overwrite?: boolean;
}

export interface MaterialisedBundle {
  readonly folder: string;
  readonly dir: string;
  readonly manifest: PluginManifest;
  readonly manifestHash: string;
  readonly files: readonly string[];
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * One bounded read of a file inside a plugin folder.
 *
 * The bundle's per-file limit is only a promise about what install wrote; a
 * folder on disk can be hand-edited between install and a later scan, analysis
 * or launch, so every reader stats first and refuses a file over the same
 * limit with the same vocabulary. Reading first and measuring the string after
 * is the unbounded read this exists to remove.
 */
export function readBoundedPluginFile(filePath: string): Buffer {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new PluginBundleError(filePath, "is not a regular file");
  }
  if (stat.size > BUNDLE_LIMITS.maxFileBytes) {
    throw new PluginBundleError(filePath, `is larger than ${BUNDLE_LIMITS.maxFileBytes} bytes`);
  }
  // The stat is a pre-check; the bytes actually read are the proof. A folder
  // file that grew between the calls must not be trusted whole.
  const bytes = fs.readFileSync(filePath);
  if (bytes.length > BUNDLE_LIMITS.maxFileBytes) {
    throw new PluginBundleError(
      filePath,
      `grew to ${bytes.length} bytes while it was read; the cap is ${BUNDLE_LIMITS.maxFileBytes}`,
    );
  }
  return bytes;
}

function fail(at: string, message: string): never {
  throw new PluginBundleError(at, message);
}

function validRelativePath(filePath: string): boolean {
  if (filePath.length === 0) return false;
  if (filePath.includes("\0")) return false;
  if (filePath.includes("\\")) return false;
  if (filePath.startsWith("/")) return false;
  if (/^[A-Za-z]:/.test(filePath)) return false;

  for (const segment of filePath.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") return false;
  }

  return true;
}

function folderName(folder: unknown, fallback: string): string {
  if (folder === undefined || folder === null) {
    if (!FOLDER.test(fallback)) fail("folder", "the manifest id is not a safe folder name");
    return fallback;
  }
  if (typeof folder !== "string") fail("folder", "must be a string");
  if (!FOLDER.test(folder)) {
    fail("folder", "must be a simple folder name using letters, digits, dot, dash or underscore");
  }
  return folder;
}

/** Pure validation: no filesystem writes, so a refusal can be reported early. */
export function validateBundle(bundle: PluginBundle): ValidatedBundle {
  if (!isRecord(bundle) || !isRecord(bundle.files)) {
    fail("files", "must be an object keyed by relative path");
  }

  const entries = Object.entries(bundle.files);
  if (entries.length === 0) fail("files", "the bundle is empty");
  if (entries.length > BUNDLE_LIMITS.maxFiles) {
    fail("files", `the bundle has more than ${BUNDLE_LIMITS.maxFiles} files`);
  }

  const files: PluginBundleFile[] = [];
  let total = 0;

  for (const [filePath, content] of entries) {
    if (!validRelativePath(filePath)) {
      fail(filePath, "must be a relative path inside the plugin folder");
    }
    if (typeof content !== "string") {
      fail(filePath, "must be text; a bundle carries strings, not bytes");
    }

    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > BUNDLE_LIMITS.maxFileBytes) {
      fail(filePath, `is larger than ${BUNDLE_LIMITS.maxFileBytes} bytes`);
    }
    total += bytes;
    if (total > BUNDLE_LIMITS.maxTotalBytes) {
      fail("files", `the bundle is larger than ${BUNDLE_LIMITS.maxTotalBytes} bytes`);
    }

    files.push({ path: filePath, content, bytes });
  }

  const manifestFile = files.find((file) => file.path === "plugin.json");
  if (manifestFile === undefined) fail("plugin.json", "the bundle has no manifest");

  const manifest = parseManifestJson(manifestFile.content);
  if (!files.some((file) => file.path === manifest.entry)) {
    fail("entry", `the bundle does not contain the manifest entry ${manifest.entry}`);
  }
  const folder = folderName(bundle.folder, manifest.id);

  return {
    files,
    manifest,
    manifestSource: manifestFile.content,
    folder,
    manifestHash: sha256Hex(manifestFile.content),
  };
}

/**
 * Stage, then rename. An overwrite keeps the old folder aside until the rename
 * succeeds, so the visible folder is always either the previous plugin or the
 * complete new one.
 */
export function materialiseBundle(
  bundle: PluginBundle,
  options: MaterialiseOptions,
): MaterialisedBundle {
  const validated = validateBundle(bundle);
  const root = path.resolve(options.dir);
  fs.mkdirSync(root, { recursive: true });

  const target = path.resolve(root, validated.folder);
  if (!isWithinPluginRoot(root, target) || target === root) {
    fail("folder", "must resolve to a child of the plugins directory");
  }
  if (fs.existsSync(target) && options.overwrite !== true) {
    fail("folder", `plugin folder ${validated.folder} already exists`);
  }

  const staging = fs.mkdtempSync(path.join(root, ".staging-"));
  let moved = false;

  try {
    for (const file of validated.files) {
      const destination = path.resolve(staging, file.path);
      if (!isWithinPluginRoot(staging, destination)) {
        fail(file.path, "escapes the plugin folder");
      }
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, file.content, "utf8");
    }

    if (fs.existsSync(target)) {
      const previous = path.join(root, `.previous-${randomUUID()}`);
      fs.renameSync(target, previous);
      try {
        fs.renameSync(staging, target);
        moved = true;
      } catch (error) {
        fs.renameSync(previous, target);
        throw error;
      }
      fs.rmSync(previous, { recursive: true, force: true });
    } else {
      fs.renameSync(staging, target);
      moved = true;
    }
  } finally {
    if (!moved || fs.existsSync(staging)) {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  return {
    folder: validated.folder,
    dir: target,
    manifest: validated.manifest,
    manifestHash: validated.manifestHash,
    files: validated.files.map((file) => file.path),
  };
}
