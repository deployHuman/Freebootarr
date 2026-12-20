/**
 * Building a live adapter from a stored row.
 *
 * The registry stores configuration; an adapter is what a search or a grab
 * actually talks to. This module is the join between them and the only place
 * that knows which core adapter an implementation id names.
 *
 * Failure is typed, always. A definition-required catalogue entry, an
 * implementation this build does not know, and an adapter that cannot be built
 * all throw `ProviderUnavailableError` with the reason attached. Returning
 * `undefined`, or a generic Torznab client for a site that needs a definition,
 * would turn a configuration mistake into an empty search result — the failure
 * mode this module exists to prevent.
 *
 * Every adapter is imported from `clients/index.ts`: qBittorrent's by-path
 * import existed only until the barrel exported it.
 */

import {
  Aria2Client,
  DelugeClient,
  QbittorrentClient,
  RtorrentClient,
  SabnzbdClient,
  TransmissionClient,
  type DownloadClient,
} from "../clients/index.js";
import { createHttpClient } from "../http/index.js";
import { isDownloadProtocol } from "../domain.js";
import { DefinitionIndexer } from "../indexers/definition/adapter.js";
import { getDefinition } from "../indexers/definition/store.js";
import {
  DEFINITION_CREDENTIALS,
  type DefinitionCredential,
} from "../indexers/definition/types.js";
import { KnabenIndexer } from "../indexers/knaben.js";
import type { Logger } from "../logs/logger.js";
import {
  isIndexerPrivacy,
  type Indexer,
  type IndexerPrivacy,
  type IndexerProtocol,
} from "../indexers/types.js";
import { TorznabIndexer, type IndexerFetchLike } from "../indexers/torznab.js";
import { implementationFor } from "./implementations.js";
import type { ProviderStore } from "./store.js";
import {
  ProviderRegistryError,
  ProviderUnavailableError,
  type ProviderImplementation,
  type ProviderKind,
  type ProviderUnavailableReason,
  type ProviderWithSecrets,
} from "./types.js";
import { messageOf } from "../errors.js";
import { stripTrailingSlash } from "../text/index.js";

export interface InstantiateOptions {
  /** Injectable transport, shared by every adapter. A test passes a fake. */
  readonly fetch?: IndexerFetchLike;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly logger?: Logger;
}

export type InstantiatedProvider =
  | { readonly kind: "download-client"; readonly client: DownloadClient }
  | { readonly kind: "indexer"; readonly indexer: Indexer };

function stringSetting(settings: Readonly<Record<string, unknown>>, field: string): string | undefined {
  const value = settings[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Secrets are validated on write too, so a miss here means the row was edited
 * outside the store or its ciphertext was lost. Naming the field keeps that a
 * configuration error rather than a constructor `TypeError` or an empty
 * credential quietly sent to the client.
 */
function secretOf(provider: ProviderWithSecrets, field: string): string | undefined {
  const value = provider.secrets[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The credentials a definition's login may ask for, only those present. */
function credentialsOf(provider: ProviderWithSecrets): Partial<Record<DefinitionCredential, string>> {
  const credentials: Partial<Record<DefinitionCredential, string>> = {};
  for (const field of DEFINITION_CREDENTIALS) {
    const value = secretOf(provider, field);
    if (value !== undefined) credentials[field] = value;
  }
  return credentials;
}

function requireSecret(provider: ProviderWithSecrets, field: string): string {
  const value = secretOf(provider, field);
  if (value === undefined) {
    throw new ProviderRegistryError(
      "invalid-config",
      `secrets.${field} is missing from the stored provider`,
      { field: `secrets.${field}` },
    );
  }
  return value;
}

/**
 * The stored settings are validated on write, so a missing URL here means the
 * row was changed outside the registry. That is a configuration error with a
 * field name, not an exception from `new URL`.
 */
export function providerBaseUrl(settings: Readonly<Record<string, unknown>>): string {
  const base = stringSetting(settings, "baseUrl");
  if (base === undefined) {
    throw new ProviderRegistryError("invalid-config", "settings.baseUrl is missing from the stored provider", {
      field: "settings.baseUrl",
    });
  }

  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new ProviderRegistryError("invalid-config", "settings.baseUrl is not an absolute URL", {
      field: "settings.baseUrl",
    });
  }

  const port = settings.port;
  if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535) {
    url.port = String(port);
  }
  return url.toString();
}

function protocolOf(
  descriptor: ProviderImplementation,
  settings: Readonly<Record<string, unknown>>,
): IndexerProtocol {
  if (descriptor.protocol !== null) return descriptor.protocol;
  const stored = settings.protocol;
  if (isDownloadProtocol(stored)) return stored;
  const fallback = descriptor.defaults.protocol;
  return isDownloadProtocol(fallback) ? fallback : "torrent";
}

function privacyOf(
  descriptor: ProviderImplementation,
  settings: Readonly<Record<string, unknown>>,
): IndexerPrivacy {
  const stored = settings.privacy;
  if (isIndexerPrivacy(stored)) return stored;
  if (descriptor.privacy !== null) return descriptor.privacy;
  const fallback = descriptor.defaults.privacy;
  return isIndexerPrivacy(fallback) ? fallback : "public";
}

function downloadHosts(settings: Readonly<Record<string, unknown>>): readonly string[] {
  const stored = settings.downloadHosts;
  if (!Array.isArray(stored)) return [];
  return stored.filter((host): host is string => typeof host === "string" && host.length > 0);
}

export function instantiateProvider(
  provider: ProviderWithSecrets,
  options: InstantiateOptions = {},
): InstantiatedProvider {
  const record = provider.record;
  const descriptor = implementationFor(record.kind, record.implementation);
  if (descriptor === null) {
    throw new ProviderUnavailableError(record.implementation, "unknown-implementation");
  }
  if (descriptor.adapter === null || !descriptor.available) {
    throw new ProviderUnavailableError(
      record.implementation,
      descriptor.unavailableReason ?? "not-implemented",
    );
  }

  if (descriptor.adapter === "qbittorrent") {
    const client = new QbittorrentClient({
      id: record.id,
      baseUrl: providerBaseUrl(record.settings),
      username: stringSetting(record.settings, "username"),
      password: provider.secrets.password,
      category: stringSetting(record.settings, "category"),
      savePath: stringSetting(record.settings, "savePath"),
      // The adapter's option is `typeof fetch`; this loose signature is what
      // both adapters are actually called with.
      fetch: options.fetch as unknown as typeof fetch | undefined,
      logger: options.logger,
    });
    return { kind: "download-client", client };
  }

  if (descriptor.adapter === "sabnzbd") {
    const url = providerBaseUrl(record.settings);
    const http = createHttpClient({
      baseUrl: stripTrailingSlash(url),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    const client = new SabnzbdClient({
      id: record.id,
      baseUrl: url,
      apiKey: provider.secrets.apiKey ?? "",
      category: stringSetting(record.settings, "category"),
      http,
      logger: options.logger,
    });
    return { kind: "download-client", client };
  }

  if (descriptor.adapter === "transmission") {
    const username = stringSetting(record.settings, "username");
    const client = new TransmissionClient({
      id: record.id,
      baseUrl: providerBaseUrl(record.settings),
      username,
      // The row validator already refuses a username without a password; a row
      // edited elsewhere is caught here rather than sending an empty credential.
      password: username === undefined ? undefined : requireSecret(provider, "password"),
      downloadDir: stringSetting(record.settings, "downloadDir"),
      timeoutMs: options.timeoutMs,
      fetch: options.fetch as unknown as typeof fetch | undefined,
      logger: options.logger,
    });
    return { kind: "download-client", client };
  }

  if (descriptor.adapter === "deluge") {
    const client = new DelugeClient({
      id: record.id,
      baseUrl: providerBaseUrl(record.settings),
      password: requireSecret(provider, "password"),
      category: stringSetting(record.settings, "category"),
      savePath: stringSetting(record.settings, "savePath"),
      timeoutMs: options.timeoutMs,
      fetch: options.fetch as unknown as typeof fetch | undefined,
      logger: options.logger,
    });
    return { kind: "download-client", client };
  }

  if (descriptor.adapter === "rtorrent") {
    const username = stringSetting(record.settings, "username");
    const client = new RtorrentClient({
      id: record.id,
      baseUrl: providerBaseUrl(record.settings),
      username,
      password: username === undefined ? undefined : requireSecret(provider, "password"),
      category: stringSetting(record.settings, "category"),
      savePath: stringSetting(record.settings, "savePath"),
      timeoutMs: options.timeoutMs,
      fetch: options.fetch as unknown as typeof fetch | undefined,
      logger: options.logger,
    });
    return { kind: "download-client", client };
  }

  if (descriptor.adapter === "aria2") {
    const client = new Aria2Client({
      id: record.id,
      baseUrl: providerBaseUrl(record.settings),
      // An aria2 endpoint with no `--rpc-secret` is legitimate: the adapter
      // sends no token rather than an empty one.
      secret: secretOf(provider, "secret"),
      savePath: stringSetting(record.settings, "savePath"),
      timeoutMs: options.timeoutMs,
      fetch: options.fetch as unknown as typeof fetch | undefined,
      logger: options.logger,
    });
    return { kind: "download-client", client };
  }

  if (descriptor.adapter === "knaben") {
    const indexer = new KnabenIndexer({
      id: record.id,
      name: record.name,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
      sleep: options.sleep,
      random: options.random,
    });
    return { kind: "indexer", indexer };
  }

  // A definition with a declared `downloadUrl` resolves the payload through the
  // session its login established; a definition with no download link hands the
  // client the release's own `downloadUrl` (`definitionGrabLink`). Everything
  // else — URL, protocol, privacy and the declared capability set — comes from
  // the stored document, and the row only supplies the id and the instance name.
  if (descriptor.adapter === "definition") {
    const definitionId = stringSetting(record.settings, "definitionId");
    if (definitionId === undefined) {
      throw new ProviderRegistryError(
        "invalid-config",
        "settings.definitionId is missing from the stored provider",
        { field: "settings.definitionId" },
      );
    }
    const read = getDefinition(definitionId);
    if (!read.ok) {
      const codes = read.errors.map((error) => error.code).join(", ");
      throw new ProviderRegistryError(
        "invalid-config",
        `settings.definitionId names definition ${definitionId}, which does not validate (${codes})`,
        { field: "settings.definitionId", definitionId },
      );
    }
    const indexer = new DefinitionIndexer(read.definition, {
      id: record.id,
      name: record.name,
      credentials: credentialsOf(provider),
      ...(options.fetch === undefined
        ? {}
        : { fetch: options.fetch as unknown as typeof fetch }),
    });
    return { kind: "indexer", indexer };
  }

  const indexer = new TorznabIndexer({
    id: record.id,
    name: record.name,
    url: providerBaseUrl(record.settings),
    apiKey: provider.secrets.apiKey,
    privacy: privacyOf(descriptor, record.settings),
    protocol: protocolOf(descriptor, record.settings),
    fetch: options.fetch,
    downloadHosts: downloadHosts(record.settings),
    now: options.now,
    timeoutMs: options.timeoutMs,
    retries: options.retries,
    sleep: options.sleep,
    random: options.random,
  });
  return { kind: "indexer", indexer };
}

export interface UnavailableProvider {
  readonly providerId: string;
  readonly implementation: string;
  readonly reason: ProviderUnavailableReason;
}

export interface BrokenProvider {
  readonly providerId: string;
  readonly code: string;
  readonly message: string;
}

interface EnabledResult<T> {
  readonly handles: readonly T[];
  /** Registered, enabled, and deliberately not built. */
  readonly unavailable: readonly UnavailableProvider[];
  /** Should have built and did not; surfaced instead of vanishing. */
  readonly failed: readonly BrokenProvider[];
}

function enabledOf<T>(
  store: ProviderStore,
  kind: ProviderKind,
  pick: (provider: InstantiatedProvider) => T,
  options: InstantiateOptions,
): EnabledResult<T> {
  const handles: T[] = [];
  const unavailable: UnavailableProvider[] = [];
  const failed: BrokenProvider[] = [];

  for (const view of store.list({ kind })) {
    if (!view.enabled) continue;
    const provider = store.withSecrets(view.id);
    if (provider === null) continue;
    try {
      handles.push(pick(instantiateProvider(provider, options)));
    } catch (error) {
      if (error instanceof ProviderUnavailableError) {
        unavailable.push({
          providerId: view.id,
          implementation: view.implementation,
          reason: error.reason,
        });
      } else if (ProviderRegistryError.is(error)) {
        failed.push({ providerId: view.id, code: error.code, message: error.message });
      } else {
        failed.push({
          providerId: view.id,
          code: "internal",
          message: messageOf(error),
        });
      }
    }
  }

  return { handles, unavailable, failed };
}

/**
 * The set a fan-out search should use, plus what it could not build. A caller
 * that only wants the list has `enabledIndexers(store).handles`; a caller that
 * reports health has the reasons beside it.
 */
export function enabledIndexers(
  store: ProviderStore,
  options: InstantiateOptions = {},
): EnabledResult<Indexer> {
  return enabledOf(store, "site", (provider) => {
    if (provider.kind !== "indexer") throw new TypeError("an indexer row built a download client");
    return provider.indexer;
  }, options);
}

/** The same contract for the grab path. */
export function enabledDownloadClients(
  store: ProviderStore,
  options: InstantiateOptions = {},
): EnabledResult<DownloadClient> {
  return enabledOf(store, "download-client", (provider) => {
    if (provider.kind !== "download-client") {
      throw new TypeError("a download-client row built an indexer");
    }
    return provider.client;
  }, options);
}
