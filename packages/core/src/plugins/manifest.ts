/**
 * The plugin manifest: the only thing this core trusts before a plugin runs.
 *
 * A manifest is data, so parsing it executes nothing. Everything it grants is
 * explicit and default-deny: network hosts, filesystem paths, secret names and
 * event subscriptions. A misspelled field or capability is an error, not a
 * silently narrower plugin, because a plugin that half-loads is harder to
 * explain than one that refuses to load.
 *
 * Compatibility is by API major version, not a semver range: the core promises
 * the manifest schema it speaks, and `coreApi` names it. That keeps parsing
 * small and makes "this plugin is for a newer core" an explicit refusal.
 */

import {
  DOWNLOAD_PROTOCOLS,
  MEDIA_TYPES,
  isDownloadProtocol,
  isMediaType,
  type DownloadProtocol,
  type MediaType,
} from "../domain.js";
import { recordField, rejectUnknownFields } from "./fields.js";
import { messageOf } from "../errors.js";

export const CORE_API = 1;

export const PLUGIN_KINDS = [
  "client",
  "indexer",
  "source",
  "metadata",
  "rater",
  "scorer",
  "validator",
] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

export const POLICY_KINDS = ["rater", "scorer", "validator"] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

export function isPolicyKind(kind: PluginKind): kind is PolicyKind {
  return (POLICY_KINDS as readonly string[]).includes(kind);
}

export function isPluginKind(value: unknown): value is PluginKind {
  return typeof value === "string" && (PLUGIN_KINDS as readonly string[]).includes(value);
}

export interface PluginCapabilities {
  /** `host` or `host:port`; `*.example.com` is allowed, schemes are not. */
  readonly network: readonly string[];
  /** Absolute paths a plugin may read; `~/` is expanded by the host. */
  readonly readPaths: readonly string[];
  /** Absolute paths a plugin may write; the host enforces dry-run first. */
  readonly writePaths: readonly string[];
  /** Secret names, never values. The host resolves them at launch. */
  readonly secrets: readonly string[];
  /** Event types the plugin may subscribe to (`decision.recorded`). */
  readonly events: readonly string[];
}

export interface PluginManifest {
  /** Namespaced lowercase id, at least two segments: `org.example.scorer`. */
  readonly id: string;
  readonly name: string;
  /** The plugin's own version. */
  readonly version: string;
  /** The core API major version this manifest is written against. */
  readonly coreApi: number;
  /** Relative path to the entry point inside the plugin folder. */
  readonly entry: string;
  readonly kinds: readonly PluginKind[];
  /** Required for policy kinds; empty for a pure adapter. */
  readonly mediaTypes: readonly MediaType[];
  /** Component names a scorer will own; required for a scorer, else empty. */
  readonly components: readonly string[];
  /** Required for a client; optional otherwise. */
  readonly protocol: DownloadProtocol | null;
  readonly capabilities: PluginCapabilities;
}

export class PluginManifestError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "PluginManifestError";
    this.path = path;
  }
}

const ID = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** True for a namespaced lowercase plugin id such as `org.example.scorer`. */
export function isPluginId(value: string): boolean {
  return ID.test(value);
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ENTRY = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/;
const HOST = /^(\*\.)?[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?$/;
const SECRET = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const COMPONENT = /^[a-z][a-z0-9_]*$/;
const EVENT = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/;

const MANIFEST_KEYS = [
  "id",
  "name",
  "version",
  "coreApi",
  "entry",
  "kinds",
  "mediaTypes",
  "components",
  "protocol",
  "capabilities",
] as const;

export const PLUGIN_CAPABILITY_KEYS = ["network", "readPaths", "writePaths", "secrets", "events"] as const;

function fail(path: string, message: string): never {
  throw new PluginManifestError(path, message);
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(path, "must be a non-empty string");
  }
  if (value.trim() !== value) fail(path, "must not have leading or trailing whitespace");
  return value;
}

function matched(value: unknown, path: string, pattern: RegExp, description: string): string {
  const result = text(value, path);
  if (!pattern.test(result)) fail(path, description);
  return result;
}

function list(value: unknown, path: string): readonly unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(path, "must be an array");
  return value;
}

function unique(values: readonly string[], path: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) fail(path, `duplicate entry ${value}`);
    seen.add(value);
  }
}

function absolutePath(value: unknown, path: string): string {
  const result = text(value, path);
  if (!result.startsWith("/") && !result.startsWith("~/")) {
    fail(path, "must be absolute (start with / or ~/)");
  }
  if (result.split("/").includes("..")) fail(path, "must not contain ..");
  if (result.includes("\0")) fail(path, "must not contain a null byte");
  return result;
}

function capabilities(value: unknown): PluginCapabilities {
  if (value === undefined || value === null) {
    return { network: [], readPaths: [], writePaths: [], secrets: [], events: [] };
  }

  const source = recordField(value, "capabilities", fail);
  rejectUnknownFields(source, PLUGIN_CAPABILITY_KEYS, "capabilities", fail);

  const network = list(source.network, "capabilities.network").map((host, index) =>
    matched(host, `capabilities.network[${index}]`, HOST, "must be host or host:port without a scheme"),
  );
  const readPaths = list(source.readPaths, "capabilities.readPaths").map((path, index) =>
    absolutePath(path, `capabilities.readPaths[${index}]`),
  );
  const writePaths = list(source.writePaths, "capabilities.writePaths").map((path, index) =>
    absolutePath(path, `capabilities.writePaths[${index}]`),
  );
  const secrets = list(source.secrets, "capabilities.secrets").map((name, index) =>
    matched(name, `capabilities.secrets[${index}]`, SECRET, "must be a secret name, not a value"),
  );
  const events = list(source.events, "capabilities.events").map((type, index) =>
    matched(type, `capabilities.events[${index}]`, EVENT, "must be a namespaced event type"),
  );

  unique(network, "capabilities.network");
  unique(readPaths, "capabilities.readPaths");
  unique(writePaths, "capabilities.writePaths");
  unique(secrets, "capabilities.secrets");
  unique(events, "capabilities.events");

  return { network, readPaths, writePaths, secrets, events };
}

/**
 * Freezes everything reachable from a parsed manifest.
 *
 * Grants are read from the manifest at enforcement time, so a mutable manifest
 * would be a self-granting escalation: a plugin could push a host into
 * `capabilities.network` and then fetch it. Frozen-on-parse removes that class
 * of bug for every consumer, not just the context.
 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

export function parseManifest(value: unknown): PluginManifest {
  const root = recordField(value, "manifest", fail);
  rejectUnknownFields(root, MANIFEST_KEYS, "manifest", fail);

  const id = matched(root.id, "id", ID, "must be a namespaced lowercase id, e.g. org.example.scorer");
  const name = text(root.name, "name");
  if (name.length > 80) fail("name", "must be 80 characters or fewer");
  const version = matched(root.version, "version", VERSION, "must be a version like 1.2.3");
  const entry = matched(
    root.entry,
    "entry",
    ENTRY,
    "must be a relative path inside the plugin folder, without ..",
  );

  if (
    typeof root.coreApi !== "number" ||
    !Number.isInteger(root.coreApi) ||
    root.coreApi < 1
  ) {
    fail("coreApi", "must be a positive integer");
  }
  const coreApi = root.coreApi;

  const kindValues = list(root.kinds, "kinds").map((kind, index) => {
    if (!isPluginKind(kind)) {
      fail(`kinds[${index}]`, `must be one of ${PLUGIN_KINDS.join(", ")}`);
    }
    return kind;
  });
  if (kindValues.length === 0) fail("kinds", "must name at least one kind");
  unique(kindValues, "kinds");
  const kinds = kindValues;

  const mediaTypeValues = list(root.mediaTypes, "mediaTypes").map((mediaType, index) => {
    if (!isMediaType(mediaType)) {
      fail(`mediaTypes[${index}]`, `must be one of ${MEDIA_TYPES.join(", ")}`);
    }
    return mediaType;
  });
  unique(mediaTypeValues, "mediaTypes");
  const mediaTypes = mediaTypeValues;

  if (kinds.some(isPolicyKind) && mediaTypes.length === 0) {
    fail("mediaTypes", "a rater, scorer or validator must name at least one media type");
  }

  const components = list(root.components, "components").map((component, index) =>
    matched(
      component,
      `components[${index}]`,
      COMPONENT,
      "must be a lowercase component name like preferred_edition",
    ),
  );
  unique(components, "components");

  if (kinds.includes("scorer") && components.length === 0) {
    fail("components", "a scorer must declare the components it owns");
  }
  if (!kinds.includes("scorer") && components.length > 0) {
    fail("components", "only a scorer may declare components");
  }

  let protocol: DownloadProtocol | null = null;
  if (root.protocol !== undefined && root.protocol !== null) {
    if (!isDownloadProtocol(root.protocol)) {
      fail("protocol", `must be one of ${DOWNLOAD_PROTOCOLS.join(", ")}`);
    }
    protocol = root.protocol;
  }
  if (kinds.includes("client") && protocol === null) {
    fail("protocol", "a client plugin must declare torrent or usenet");
  }

  return deepFreeze({
    id,
    name,
    version,
    coreApi,
    entry,
    kinds,
    mediaTypes,
    components,
    protocol,
    capabilities: capabilities(root.capabilities),
  });
}

export function parseManifestJson(source: string): PluginManifest {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new PluginManifestError(
      "manifest",
      `is not valid JSON: ${messageOf(error)}`,
    );
  }
  return parseManifest(value);
}

/** Refuses a manifest written for another core API before any code runs. */
export function assertCompatible(manifest: PluginManifest, coreApi: number = CORE_API): void {
  if (manifest.coreApi !== coreApi) {
    fail(
      "coreApi",
      `plugin targets core API ${manifest.coreApi}; this core speaks ${coreApi}`,
    );
  }
}
