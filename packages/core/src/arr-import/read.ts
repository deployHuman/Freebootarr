/**
 * Reading one running *arr app over its own API.
 *
 * The reader's only job is to turn the app's JSON into the shapes in `types.ts`
 * without losing what it cannot parse. Decisions about what to write belong to
 * `plan.ts`; secrets never come back from the app at all (its API masks them),
 * so this module can never carry one into a plan.
 *
 * The transport is the shared HTTP client: the address is the only allowed
 * origin, redirects off it are refused, and the key travels as `X-Api-Key`
 * rather than in a query string.
 */

import { CONFIG } from "../config/index.js";
import type { DownloadProtocol } from "../domain.js";
import { isDownloadProtocol } from "../domain.js";
import { createHttpClient, HttpError, type HttpClient } from "../http/index.js";
import { isRecord } from "../json.js";
import {
  ARR_RESOURCE_LABELS,
  ARR_RESOURCE_PATHS,
  ARR_STATUS_PATH,
  arrDescriptor,
  arrPrivacy,
} from "./sources.js";
import {
  ArrImportError,
  type ArrApplication,
  type ArrFetch,
  type ArrDownloadClient,
  type ArrFields,
  type ArrIndexer,
  type ArrKind,
  type ArrRemotePathMapping,
  type ArrResourceName,
  type ArrRootFolder,
  type ArrSnapshot,
  type ArrStatus,
} from "./types.js";
import { arrApiRootCandidates, arrResourceUrl, arrTarget, normaliseApiRoot } from "./target.js";
import { trimmedText } from "../text/values.js";

/** The most rows one resource may contribute, from config. */
export interface ArrReadLimits {
  readonly maxRoots: number;
  readonly maxClients: number;
  readonly maxIndexers: number;
  readonly maxRemotePathMappings: number;
  readonly maxApplications: number;
}

export interface ArrReadOptions {
  readonly kind: ArrKind;
  readonly baseUrl: string;
  readonly apiKey: string;
  /** From `initialize.json` when the app named its own root. */
  readonly apiRoot?: string | undefined;
  readonly limits?: Partial<ArrReadLimits> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: ArrFetch | undefined;
  readonly signal?: AbortSignal | undefined;
}

function limitsWith(overrides: Partial<ArrReadLimits> | undefined): ArrReadLimits {
  return {
    maxRoots: overrides?.maxRoots ?? CONFIG.arrImport.maxRoots.default,
    maxClients: overrides?.maxClients ?? CONFIG.arrImport.maxClients.default,
    maxIndexers: overrides?.maxIndexers ?? CONFIG.arrImport.maxIndexers.default,
    maxRemotePathMappings:
      overrides?.maxRemotePathMappings ?? CONFIG.arrImport.maxRemotePathMappings.default,
    maxApplications: overrides?.maxApplications ?? CONFIG.arrImport.maxApplications.default,
  };
}

function idOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

function protocolOf(value: unknown): DownloadProtocol | "unknown" {
  const raw = trimmedText(value).toLowerCase();
  return isDownloadProtocol(raw) ? raw : "unknown";
}

/** `fields: [{name,value}]` → a map. The last duplicate wins, as the app did. */
function fieldsOf(value: unknown): ArrFields {
  if (!Array.isArray(value)) return {};
  const fields: Record<string, unknown> = {};
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const name = trimmedText(entry["name"]);
    if (name.length === 0) continue;
    fields[name] = entry["value"];
  }
  return fields;
}

/**
 * Sonarr/Radarr/Lidarr have no single `enable` on an indexer; Prowlarr does.
 * The three switches are the current app's answer, and "all off" is disabled.
 */
const INDEXER_ENABLE_FIELDS = ["enableRss", "enableAutomaticSearch", "enableInteractiveSearch"];

function indexerEnabled(record: Record<string, unknown>): boolean {
  if (typeof record["enable"] === "boolean") return record["enable"];
  const switches = INDEXER_ENABLE_FIELDS;
  const present = switches.filter((name) => typeof record[name] === "boolean");
  if (present.length === 0) return true;
  return present.some((name) => record[name] === true);
}

function rootFolderOf(value: unknown): ArrRootFolder | null {
  if (!isRecord(value)) return null;
  const path = trimmedText(value["path"]);
  if (path.length === 0) return null;
  return { id: idOf(value["id"]), path, accessible: value["accessible"] !== false };
}

function downloadClientOf(value: unknown): ArrDownloadClient | null {
  if (!isRecord(value)) return null;
  const implementation = trimmedText(value["implementation"]);
  if (implementation.length === 0) return null;
  const implementationName = trimmedText(value["implementationName"]) || implementation;
  return {
    id: idOf(value["id"]),
    name: trimmedText(value["name"]) || implementationName,
    implementation,
    implementationName,
    enabled: value["enable"] !== false,
    protocol: protocolOf(value["protocol"]),
    fields: fieldsOf(value["fields"]),
  };
}

function indexerOf(value: unknown): ArrIndexer | null {
  if (!isRecord(value)) return null;
  const implementation = trimmedText(value["implementation"]);
  if (implementation.length === 0) return null;
  const implementationName = trimmedText(value["implementationName"]) || implementation;
  return {
    id: idOf(value["id"]),
    name: trimmedText(value["name"]) || implementationName,
    implementation,
    implementationName,
    definitionName: trimmedText(value["definitionName"]) || null,
    enabled: indexerEnabled(value),
    protocol: protocolOf(value["protocol"]),
    privacy: arrPrivacy(value["privacy"]),
    fields: fieldsOf(value["fields"]),
  };
}

function remotePathMappingOf(value: unknown): ArrRemotePathMapping | null {
  if (!isRecord(value)) return null;
  const host = trimmedText(value["host"]);
  const remotePath = trimmedText(value["remotePath"]);
  const localPath = trimmedText(value["localPath"]);
  if (host.length === 0 || remotePath.length === 0 || localPath.length === 0) return null;
  return { id: idOf(value["id"]), host, remotePath, localPath };
}

function applicationOf(value: unknown): ArrApplication | null {
  if (!isRecord(value)) return null;
  const implementation = trimmedText(value["implementation"]);
  if (implementation.length === 0) return null;
  return {
    id: idOf(value["id"]),
    name: trimmedText(value["name"]) || implementation,
    implementation,
  };
}

/**
 * The two transport failures every read shares. The caller adds what it was
 * reading; the status and the "is it reachable" sentence stay one home.
 */
function transportFailure(error: HttpError, reading: string): ArrImportError | null {
  if (error.kind === "auth") {
    return new ArrImportError("key-refused", `the app refused the key${reading}`, {
      status: error.status,
    });
  }
  if (error.kind === "unreachable") {
    return new ArrImportError(
      "unreachable",
      `the app did not answer${reading}; check the address and that it is reachable from here`,
    );
  }
  return null;
}

/** A resource body must be a list; anything else is a protocol failure. */
function rowsOf(value: unknown, resource: ArrResourceName): unknown[] {
  if (!Array.isArray(value)) {
    throw new ArrImportError(
      "protocol",
      `the app answered ${resource} with something that is not a list`,
    );
  }
  return value;
}

/** One resource read, with 404 and an oversized body turned into a fact. */
async function readResource(
  client: HttpClient,
  target: URL,
  apiRoot: string,
  resource: ArrResourceName,
  signal: AbortSignal | undefined,
): Promise<{ rows: unknown[]; note: string | null }> {
  try {
    const body = await client.getJson(
      arrResourceUrl(target, apiRoot, ARR_RESOURCE_PATHS[resource]),
      { retryable: true, ...(signal === undefined ? {} : { signal }) },
    );
    return { rows: rowsOf(body, resource), note: null };
  } catch (error) {
    if (ArrImportError.is(error)) throw error;
    if (HttpError.is(error)) {
      const failure = transportFailure(error, ` while reading ${resource}`);
      if (failure !== null) throw failure;
      if (error.status === 404) {
        return { rows: [], note: `this app does not answer ${resource}` };
      }
      if (error.kind === "too-large") {
        throw new ArrImportError(
          "protocol",
          `the app's ${resource} answer is larger than this build reads`,
        );
      }
      throw new ArrImportError(
        "protocol",
        `the app's ${resource} answer was not usable (${error.kind})`,
      );
    }
    throw new ArrImportError(
      "protocol",
      `the app's ${resource} answer could not be read as JSON`,
    );
  }
}

/** Read `system/status` at one API root, with the typed failures the caller maps. */
async function statusAt(
  client: HttpClient,
  target: URL,
  apiRoot: string,
  signal: AbortSignal | undefined,
): Promise<ArrStatus> {
  let body: unknown;
  try {
    body = await client.getJson(arrResourceUrl(target, apiRoot, ARR_STATUS_PATH), {
      retryable: false,
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (ArrImportError.is(error)) throw error;
    if (HttpError.is(error)) {
      const failure = transportFailure(error, "");
      if (failure !== null) throw failure;
      if (error.status === 404) {
        throw new ArrImportError("protocol", "that API root is not there");
      }
    }
    throw new ArrImportError("protocol", "the app's status could not be read");
  }
  if (!isRecord(body) || trimmedText(body["appName"]).length === 0) {
    throw new ArrImportError("protocol", "the app's status did not name a product");
  }
  return {
    appName: trimmedText(body["appName"]),
    version: trimmedText(body["version"]),
    instanceName: trimmedText(body["instanceName"]) || trimmedText(body["appName"]),
  };
}

interface DiscoveredRoot {
  readonly apiRoot: string;
  readonly status: ArrStatus;
}

/**
 * The first API root that answers a status.
 *
 * An auth refusal wins over a 404: a wrong key refuses every candidate, while a
 * wrong version only misses some. A wrong version on a wrong address ends as a
 * protocol failure, which is still a different answer from "the key is bad".
 */
async function discoverRoot(
  client: HttpClient,
  target: URL,
  provided: string | undefined,
  signal: AbortSignal | undefined,
): Promise<DiscoveredRoot> {
  let auth: ArrImportError | null = null;
  let unreachable: ArrImportError | null = null;
  let protocol: ArrImportError | null = null;

  for (const apiRoot of arrApiRootCandidates(target, provided)) {
    try {
      const status = await statusAt(client, target, apiRoot, signal);
      return { apiRoot: normaliseApiRoot(apiRoot), status };
    } catch (error) {
      const failure = ArrImportError.is(error)
        ? error
        : new ArrImportError("protocol", "the app's status could not be read");
      if (failure.code === "key-refused") auth = failure;
      else if (failure.code === "unreachable") unreachable = failure;
      else if (failure.code === "protocol") protocol = failure;
    }
  }

  if (auth !== null) throw auth;
  throw (
    unreachable ??
    protocol ??
    new ArrImportError(
      "unreachable",
      "the app did not answer; check the address and that it is reachable from here",
    )
  );
}

/** One read of one app, bounded and normalised. */
export async function readArrSnapshot(options: ArrReadOptions): Promise<ArrSnapshot> {
  const descriptor = arrDescriptor(options.kind);
  const target = arrTarget(options.baseUrl);
  const apiKey = options.apiKey.trim();
  if (apiKey.length === 0) {
    throw new ArrImportError("key-required", "an API key is required to read this app");
  }

  const client = createHttpClient({
    baseUrl: target.href,
    headers: { accept: "application/json", "x-api-key": apiKey },
    timeoutMs: options.timeoutMs ?? CONFIG.arrImport.timeoutMs.default,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  const discovered = await discoverRoot(client, target, options.apiRoot, options.signal);
  if (discovered.status.appName.toLowerCase() !== descriptor.appName.toLowerCase()) {
    throw new ArrImportError(
      "kind-mismatch",
      `the app at that address is ${discovered.status.appName}, not ${descriptor.appName}`,
      { expected: descriptor.appName, actual: discovered.status.appName },
    );
  }

  const limits = limitsWith(options.limits);
  const caps: Readonly<Record<ArrResourceName, number>> = {
    rootFolders: limits.maxRoots,
    downloadClients: limits.maxClients,
    indexers: limits.maxIndexers,
    remotePathMappings: limits.maxRemotePathMappings,
    applications: limits.maxApplications,
  };

  const truncated: ArrResourceName[] = [];
  const notes: string[] = [];
  const read = async <T>(
    resource: ArrResourceName,
    parse: (value: unknown) => T | null,
  ): Promise<T[]> => {
    if (!descriptor.resources.includes(resource)) return [];
    const answer = await readResource(
      client,
      target,
      discovered.apiRoot,
      resource,
      options.signal,
    );
    if (answer.note !== null) notes.push(answer.note);
    const parsed = answer.rows
      .map(parse)
      .filter((entry): entry is T => entry !== null);
    const cap = caps[resource];
    if (parsed.length > cap) {
      truncated.push(resource);
      notes.push(
        `read the first ${cap} ${ARR_RESOURCE_LABELS[resource]}; the old app holds more`,
      );
      return parsed.slice(0, cap);
    }
    return parsed;
  };

  const rootFolders = await read("rootFolders", rootFolderOf);
  const downloadClients = await read("downloadClients", downloadClientOf);
  const indexers = await read("indexers", indexerOf);
  const remotePathMappings = await read("remotePathMappings", remotePathMappingOf);
  const applications = await read("applications", applicationOf);

  if (descriptor.proxyIndexers && applications.length > 0) {
    notes.push(
      "Prowlarr hides the API keys of the apps it fills, so its applications are shown but not imported",
    );
  }

  return {
    kind: options.kind,
    baseUrl: target.origin + (target.pathname === "/" ? "" : target.pathname),
    apiRoot: normaliseApiRoot(discovered.apiRoot),
    status: discovered.status,
    rootFolders,
    downloadClients,
    indexers,
    remotePathMappings,
    applications,
    truncated,
    notes,
  };
}
