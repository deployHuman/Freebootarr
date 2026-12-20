/**
 * Integration-instance routes.
 *
 * A router module, like `wanted.ts`: `handleIntegrations` returns true when it
 * handled the request and false otherwise, so the process entry point wires it
 * without this file knowing the rest of the surface. It is deliberately not
 * mounted here — `app.ts` belongs to another workstream.
 *
 * Secrets are accepted in a request body and never echoed. A list response
 * carries `hasApiKey`; a failed test carries a kind and a message, not the
 * upstream body. The app provides authenticated attribution for audited writes.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  IntegrationConfigStore,
  IntegrationError,
  appendEvent,
  deleteMediaPlaylistsForIntegration,
  effectiveSettings,
  isFavouriteSource,
  isIntegrationKind,
  listMediaServerImplementations,
  mediaServerImplementation,
  mediaServerImplementationView,
  mediaServerSecretName,
  normaliseBaseUrl,
  providerBaseUrl,
  QbittorrentClient,
  QbittorrentIntegration,
  selectMediaPlaylists,
  storableIntegrationKinds,
  syncFavouriteCandidates,
  syncMediaPlaylists,
  type IntegrationInstanceView,
  type IntegrationUpdate,
  type MediaServerCapabilities,
  type MediaServerClientOptions,
  type MediaServerImplementation,
  type MediaServerPort,
  type ProviderService,
  type ProviderView,
} from "@freebootarr/core";
import {
  HttpError,
  dryRunOf,
  integerParam,
  objectBody,
  queryValue,
  readJson,
  requireMethod,
  requireText,
  send,
} from "./http.js";
import { backfillDiscoveryImports } from "./discovery-additions.js";
import { mediaServerClientOptions } from "./media-server-options.js";
import { providerFailure } from "./providers.js";

export const QBIT_PROVIDER_PREFIX = "provider:";

let singleton: IntegrationConfigStore | null = null;

/**
 * One store per process. The qBittorrent router is a separate module and must
 * see the instances this router added, so the accessor is shared rather than
 * each module opening its own copy of the file.
 */
export function integrationStore(): IntegrationConfigStore {
  if (singleton === null) singleton = new IntegrationConfigStore();
  return singleton;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requireText(value, field);
}

/**
 * Non-secret metadata accepts an empty string so a form can clear a category.
 * `undefined` leaves the field alone.
 */
function optionalMetadata(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  return value.trim();
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new HttpError(400, `${field} must be a boolean`);
  return value;
}

/** The one mapping from an integration failure to an HTTP answer. */
export function integrationFailure(error: unknown): never {
  if (!IntegrationError.is(error)) throw error;
  const details = {
    kind: error.kind,
    ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
  };
  switch (error.kind) {
    case "auth":
      throw new HttpError(401, error.message, details);
    case "not-found":
      throw new HttpError(404, error.message, details);
    case "rate-limited":
      throw new HttpError(429, error.message, details);
    case "unavailable":
      throw new HttpError(503, error.message, details);
    case "invalid":
      throw new HttpError(400, error.message, details);
  }
}

export function integrationInstanceOr404(id: string): IntegrationInstanceView {
  const instance = integrationStore().get(id);
  if (instance === null) throw new HttpError(404, `integration instance ${id} does not exist`);
  return instance;
}

/** The namespaced compatibility ID never aliases a file-backed record. */
function providerInstance(provider: ProviderView): IntegrationInstanceView & { providerId: string } {
  const { username, category } = provider.settings;
  return {
    id: `${QBIT_PROVIDER_PREFIX}${provider.id}`,
    providerId: provider.id,
    kind: "qbittorrent",
    name: provider.name,
    baseUrl: providerBaseUrl(provider.settings).replace(/\/+$/, ""),
    ...(typeof username === "string" ? { username } : {}),
    ...(typeof category === "string" ? { category } : {}),
    enabled: provider.enabled,
    createdAt: provider.createdAt,
    createdBy: "registry",
    source: "stored",
    hasApiKey: Object.hasOwn(provider.secrets, "password"),
    secretLabel: "password",
    available: true,
    unavailableReason: null,
  };
}

export function isQbitProvider(provider: ProviderView): boolean {
  return provider.kind === "download-client" && provider.implementation === "qbittorrent";
}

interface CompatibilityProvider {
  readonly service: ProviderService;
  readonly row: ProviderView;
}

function compatibilityProvider(
  id: string,
  service: ProviderService | undefined,
): CompatibilityProvider | null {
  if (!id.startsWith(QBIT_PROVIDER_PREFIX)) return null;
  const providerId = id.slice(QBIT_PROVIDER_PREFIX.length);
  const row = service?.get(providerId);
  if (service === undefined || row == null || row.archived || !isQbitProvider(row)) {
    throw new HttpError(404, `integration instance ${id} does not exist`);
  }
  return { service, row };
}

export function qbitIntegrationForProvider(
  service: ProviderService,
  provider: ProviderView,
): QbittorrentIntegration {
  if (!isQbitProvider(provider)) {
    throw new HttpError(400, "this route needs qbittorrent");
  }
  try {
    const built = service.instantiate(provider.id);
    if (built?.kind !== "download-client" || !(built.client instanceof QbittorrentClient)) {
      throw new HttpError(409, "the qBittorrent provider is not available");
    }
    return new QbittorrentIntegration(built.client);
  } catch (error) {
    throw providerFailure(error);
  }
}

function compatibilitySettings(
  fields: IntegrationUpdate,
  previous: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const settings = { ...previous };
  if (fields.baseUrl !== undefined) {
    settings.baseUrl = normaliseBaseUrl(fields.baseUrl);
    // An explicit URL from an integration replaces the address, including its port.
    delete settings.port;
  }
  for (const field of ["username", "category"] as const) {
    const value = fields[field];
    if (value === undefined) continue;
    if (value === "") delete settings[field];
    else settings[field] = value;
  }
  return settings;
}

function updateCompatibilityProvider(
  target: CompatibilityProvider,
  fields: IntegrationUpdate,
): IntegrationInstanceView {
  const { row, service } = target;
  try {
    return providerInstance(service.update(row.id, {
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.enabled === undefined ? {} : { enabled: fields.enabled }),
      ...(fields.baseUrl === undefined && fields.username === undefined && fields.category === undefined
        ? {}
        : { settings: compatibilitySettings(fields, row.settings) }),
      ...(fields.apiKey === undefined ? {} : { secrets: { password: fields.apiKey } }),
    }));
  } catch (error) {
    if (IntegrationError.is(error)) integrationFailure(error);
    throw providerFailure(error);
  }
}

function findIntegration(id: string, service: ProviderService | undefined): IntegrationInstanceView {
  const provider = compatibilityProvider(id, service);
  return provider === null ? integrationInstanceOr404(id) : providerInstance(provider.row);
}

export function mediaServerFor(
  instance: IntegrationInstanceView,
  options: MediaServerClientOptions = mediaServerClientOptions(),
): {
  readonly port: MediaServerPort;
  readonly implementation: MediaServerImplementation;
} {
  if (instance.kind === "qbittorrent") {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is qbittorrent; this route needs a media server`,
    );
  }
  const implementation = mediaServerImplementation(instance.kind);
  if (implementation === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${instance.kind}; this build has no adapter for it`,
    );
  }
  if (!implementation.available) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${implementation.label}; ` +
        `this build has no adapter for it (${implementation.unavailableReason})`,
    );
  }
  const secret = integrationStore().apiKeyFor(instance.id);
  if (secret === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} has no ${mediaServerSecretName(implementation)}`,
    );
  }
  return {
    implementation,
    port: implementation.client({
      instanceId: instance.id,
      baseUrl: instance.baseUrl,
      secret,
      settings: instance.username === undefined ? {} : { username: instance.username },
      options,
    }),
  };
}

function errorResult(error: unknown): { kind: string; message: string; retryAfterMs?: number } {
  if (IntegrationError.is(error)) {
    return {
      kind: error.kind,
      message: error.message,
      ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
    };
  }
  return {
    kind: "unavailable",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * A capability the descriptor does not claim. A server that cannot search is
 * not broken; the refusal says what it cannot do instead of building a client
 * that answers with an empty list.
 */
function requireCapability(
  instance: IntegrationInstanceView,
  implementation: MediaServerImplementation,
  capability: keyof MediaServerCapabilities,
  action: string,
): void {
  if (implementation.capabilities[capability]) return;
  throw new HttpError(
    400,
    `integration instance ${instance.name} is ${implementation.label}; it has no ${action}`,
  );
}

/** A qBittorrent row is not broken; the refusal names the router that does own the action. */
function qbitRefusal(
  instance: IntegrationInstanceView,
  action: string,
  endpoint: string,
): never {
  throw new HttpError(
    400,
    `integration instance ${instance.name} is qbittorrent; it has no ${action} — ` +
      `use GET /api/qbit/${encodeURIComponent(instance.id)}/${endpoint}`,
  );
}

async function addOrUpdate(
  request: IncomingMessage,
  response: ServerResponse,
  service: ProviderService | undefined,
  actor: string,
): Promise<void> {
  const body = objectBody(await readJson(request));

  const id = optionalText(body.id, "id");
  if (id !== undefined) {
    const provider = compatibilityProvider(id, service);
    const existing = provider === null ? integrationInstanceOr404(id) : providerInstance(provider.row);
    if (body.kind !== undefined) {
      const kind = requireText(body.kind, "kind");
      if (!isIntegrationKind(kind)) {
        throw new HttpError(
          400,
          `kind must be one of ${storableIntegrationKinds().join(", ")}`,
        );
      }
      if (kind !== existing.kind) {
        throw new HttpError(400, "kind cannot be changed; delete the instance and add another");
      }
    }

    const name = optionalText(body.name, "name");
    const baseUrl = optionalText(body.baseUrl, "baseUrl");
    const apiKey = optionalText(body.apiKey, "apiKey");
    const username = optionalMetadata(body.username, "username");
    const category = optionalMetadata(body.category, "category");
    const playlistUserId = optionalMetadata(body.playlistUserId, "playlistUserId");
    const enabled = optionalBoolean(body.enabled, "enabled");
    const patch = {
      ...(name === undefined ? {} : { name }),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(username === undefined ? {} : { username }),
      ...(category === undefined ? {} : { category }),
      ...(playlistUserId === undefined ? {} : { playlistUserId }),
      ...(enabled === undefined ? {} : { enabled }),
    };
    if (Object.keys(patch).length === 0) {
      throw new HttpError(400, "nothing to update");
    }

    try {
      const instance = provider === null
        ? integrationStore().update(id, patch, actor)
        : updateCompatibilityProvider(provider, patch);
      send(response, 200, { instance });
    } catch (error) {
      integrationFailure(error);
    }
    return;
  }

  const kind = requireText(body.kind, "kind");
  if (!isIntegrationKind(kind)) {
    throw new HttpError(400, `kind must be one of ${storableIntegrationKinds().join(", ")}`);
  }
  const username = optionalMetadata(body.username, "username");
  const category = optionalMetadata(body.category, "category");
  const playlistUserId = optionalMetadata(body.playlistUserId, "playlistUserId");
  const enabled = optionalBoolean(body.enabled, "enabled");

  const input = {
    kind,
    name: requireText(body.name, "name"),
    baseUrl: requireText(body.baseUrl, "baseUrl"),
    apiKey: requireText(body.apiKey, "apiKey"),
    ...(username === undefined ? {} : { username }),
    ...(category === undefined ? {} : { category }),
    ...(playlistUserId === undefined ? {} : { playlistUserId }),
    ...(enabled === undefined ? {} : { enabled }),
  };

  try {
    const instance = kind === "qbittorrent" && service !== undefined
      ? providerInstance(service.create({
          id: randomUUID(),
          kind: "download-client",
          implementation: "qbittorrent",
          name: input.name,
          settings: compatibilitySettings(input),
          secrets: { password: input.apiKey },
          ...(enabled === undefined ? {} : { enabled }),
        }))
      : integrationStore().add(input, actor);
    send(response, 201, { instance });
  } catch (error) {
    if (kind === "qbittorrent" && service !== undefined && !IntegrationError.is(error)) {
      throw providerFailure(error);
    }
    integrationFailure(error);
  }
}

async function qbitTest(integration: QbittorrentIntegration) {
  const probe = await integration.probe();
  return {
    ok: true,
    kind: "qbittorrent",
    version: probe.version,
    apiVersion: probe.apiVersion,
    categoryCount: probe.categories.length,
  };
}

/**
 * The kind dispatch for a connection test. It is exported so a test can pin
 * the unknown-kind answer that the store itself cannot produce.
 */
export async function testIntegrationInstance(
  instance: IntegrationInstanceView,
  secret: string | null,
): Promise<{
  ok: boolean;
  kind: string;
  version?: string;
  apiVersion?: string;
  categoryCount?: number;
}> {
  if (instance.kind === "qbittorrent") {
    if (secret === null) {
      throw new HttpError(400, `integration instance ${instance.name} has no password`);
    }
    return qbitTest(new QbittorrentIntegration(instance, secret));
  }

  const implementation = mediaServerImplementation(instance.kind);
  if (implementation === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${instance.kind}; this build has no adapter for it`,
    );
  }
  if (!implementation.available) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${implementation.label}; ` +
        `this build has no adapter for it (${implementation.unavailableReason})`,
    );
  }
  if (secret === null) {
    throw new HttpError(
      400,
      `integration instance ${instance.name} has no ${mediaServerSecretName(implementation)}`,
    );
  }
  await implementation
    .client({
      instanceId: instance.id,
      baseUrl: instance.baseUrl,
      secret,
      settings: instance.username === undefined ? {} : { username: instance.username },
      options: mediaServerClientOptions(),
    })
    .test();
  return { ok: true, kind: instance.kind };
}

async function testConnection(
  response: ServerResponse,
  instance: IntegrationInstanceView,
  provider: CompatibilityProvider | null,
): Promise<void> {
  try {
    const result = provider === null
      ? await testIntegrationInstance(instance, integrationStore().apiKeyFor(instance.id))
      : await qbitTest(qbitIntegrationForProvider(provider.service, provider.row));
    send(response, 200, result);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    send(response, 200, { ok: false, kind: instance.kind, error: errorResult(error) });
  }
}

export async function handleIntegrations(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  service?: ProviderService,
  actor = "ui:local",
): Promise<boolean> {
  if (path !== "/api/integrations" && !path.startsWith("/api/integrations/")) return false;

  if (path === "/api/integrations/implementations") {
    // The picker, the integrations form and the CLI all render from this list.
    // It is the media-server counterpart of `/api/providers/implementations`,
    // and the `client` factory is stripped: a function is not a wire shape.
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      implementations: listMediaServerImplementations().map(mediaServerImplementationView),
    });
    return true;
  }

  if (path === "/api/integrations") {
    if (method === "GET") {
      const providerViews = service?.list({ kind: "download-client" })
        .filter(isQbitProvider)
        .map(providerInstance) ?? [];
      const instances = [...integrationStore().list(), ...providerViews];
      send(response, 200, {
        instances,
        envFallback: instances.some((instance) => instance.source === "env"),
      });
      return true;
    }
    if (method === "POST") {
      await addOrUpdate(request, response, service, actor);
      return true;
    }
    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const testPath = /^\/api\/integrations\/([^/]+)\/test$/.exec(path);
  if (testPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(testPath[1] ?? "");
    const provider = compatibilityProvider(id, service);
    const instance = provider === null ? integrationInstanceOr404(id) : providerInstance(provider.row);
    await testConnection(response, instance, provider);
    return true;
  }

  const tenantPath = /^\/api\/integrations\/([^/]+)\/musicbrainz-tenant$/.exec(path);
  if (tenantPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const id = decodeURIComponent(tenantPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "MusicBrainz report", "probe");
    const { port } = mediaServerFor(instance);
    if (port.musicBrainzTenant === undefined) {
      // An adapter without the method cannot tell us, and "cannot tell" is the
      // verdict rather than a refusal: the report is advisory.
      send(response, 200, {
        tenant: {
          verdict: "unknown",
          plugins: [],
          libraries: [],
          reason: "this adapter cannot read its server's plugin configuration",
        },
      });
      return true;
    }
    try {
      send(response, 200, { tenant: await port.musicBrainzTenant() });
    } catch (error) {
      // The whole point of this report is to explain a shared limit, not to
      // fail a page: an unreachable server is `unknown` with its reason.
      send(response, 200, {
        tenant: {
          verdict: "unknown",
          plugins: [],
          libraries: [],
          reason: IntegrationError.is(error)
            ? `${error.kind}: ${error.message}`
            : "the server did not answer the question",
        },
      });
    }
    return true;
  }

  const refreshPath = /^\/api\/integrations\/([^/]+)\/refresh$/.exec(path);
  if (refreshPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(refreshPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "library refresh", "probe");
    const { port, implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "refresh", "library refresh");
    try {
      await port.refreshLibrary();
      send(response, 200, { ok: true, kind: instance.kind });
    } catch (error) {
      integrationFailure(error);
    }
    return true;
  }

  const searchPath = /^\/api\/integrations\/([^/]+)\/search$/.exec(path);
  if (searchPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const id = decodeURIComponent(searchPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "library search", "categories");
    const options = mediaServerClientOptions();
    const { port, implementation } = mediaServerFor(instance, options);
    requireCapability(instance, implementation, "search", "library search");
    const term = requireText(queryValue(url, "term"), "term");
    const limit = integerParam(url, "limit") ?? effectiveSettings().integrations.search_limit;
    if (limit < 1 || limit > options.maxSearchLimit) {
      throw new HttpError(
        400,
        `limit must be between 1 and ${options.maxSearchLimit}`,
      );
    }
    try {
      const items = await port.search(term, limit);
      send(response, 200, { items });
    } catch (error) {
      integrationFailure(error);
    }
    return true;
  }

  const usersPath = /^\/api\/integrations\/([^/]+)\/users$/.exec(path);
  if (usersPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const id = decodeURIComponent(usersPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "user listing", "probe");
    const { port, implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "users", "user listing");
    if (port.users === undefined) {
      throw new HttpError(
        400,
        `integration instance ${instance.name} is ${implementation.label}; ` +
          "it has no user listing",
      );
    }
    try {
      send(response, 200, { users: await port.users() });
    } catch (error) {
      integrationFailure(error);
    }
    return true;
  }

  const favouritesPath = /^\/api\/integrations\/([^/]+)\/favourites\/sync$/.exec(path);
  if (favouritesPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(favouritesPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "favourites", "probe");
    const { port, implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "favourites", "favourites");
    if (port.favourites === undefined) {
      throw new HttpError(
        400,
        `integration instance ${instance.name} is ${implementation.label}; ` +
          "it has no favourites read",
      );
    }
    if (!isFavouriteSource(instance.kind)) {
      throw new HttpError(
        400,
        `integration instance ${instance.name} is ${instance.kind}; ` +
          "its favourites cannot become a taste candidate",
      );
    }

    const body = objectBody(await readJson(request));
    const userId = requireText(body.userId, "userId");
    const dryRun = dryRunOf(body, { default: false });

    try {
      const favourites = await port.favourites(
        userId,
        CONFIG.integrations.favouritesLimit.default,
      );
      const sync = syncFavouriteCandidates({
        source: instance.kind,
        instanceId: instance.id,
        userId,
        favourites,
        actor,
        dryRun,
      });
      send(response, 200, { sync });
    } catch (error) {
      integrationFailure(error);
    }
    return true;
  }

  const playlistsPath = /^\/api\/integrations\/([^/]+)\/playlists$/.exec(path);
  if (playlistsPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const id = decodeURIComponent(playlistsPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "playlists", "probe");
    const { implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "playlists", "playlist management");
    const settings = effectiveSettings();
    send(response, 200, {
      integrationId: instance.id,
      integrationName: instance.name,
      playlistUserId: instance.playlistUserId ?? null,
      enabled: settings.playlists.enabled,
      capabilities: { playlists: implementation.capabilities.playlists === true },
      playlists: selectMediaPlaylists(instance.id),
    });
    return true;
  }

  const playlistSyncPath = /^\/api\/integrations\/([^/]+)\/playlists\/sync$/.exec(path);
  if (playlistSyncPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(playlistSyncPath[1] ?? "");
    const instance = findIntegration(id, service);
    if (instance.kind === "qbittorrent") qbitRefusal(instance, "playlists", "probe");
    const { port, implementation } = mediaServerFor(instance);
    requireCapability(instance, implementation, "playlists", "playlist management");
    if (port.playlists === undefined) {
      throw new HttpError(
        400,
        `integration instance ${instance.name} is ${implementation.label}; it has no playlist management`,
      );
    }
    const body = objectBody(await readJson(request));
    const dryRun = dryRunOf(body, { default: true });
    if (!dryRun && body.confirm !== true) {
      throw new HttpError(
        400,
        "applying a playlist sync needs confirm: true; the default is a dry run",
        { code: "confirm-required" },
      );
    }
    const settings = effectiveSettings();
    if (!dryRun && !settings.playlists.enabled) {
      throw new HttpError(
        409,
        "media playlists are disabled; turn on playlists.enabled before applying a sync",
        { code: "playlists-disabled" },
      );
    }
    try {
      backfillDiscoveryImports();
    } catch {
      // Provenance backfill is best effort; the sync still reports what it can see.
    }
    const report = await syncMediaPlaylists({
      integrations: [
        {
          id: instance.id,
          name: instance.name,
          implementation: instance.kind,
          playlistUserId: instance.playlistUserId ?? null,
          port,
        },
      ],
      settings,
      dryRun,
      actor,
      ...(dryRun ? {} : { emit: (type: string, payload: Record<string, unknown>) => { appendEvent({ type, actor, payload }); } }),
    });
    send(response, 200, report);
    return true;
  }

  const itemPath = /^\/api\/integrations\/([^/]+)$/.exec(path);
  if (itemPath !== null) {
    if (!requireMethod(request, response, ["DELETE"])) return true;
    const id = decodeURIComponent(itemPath[1] ?? "");
    const provider = compatibilityProvider(id, service);
    if (provider !== null) {
      try {
        provider.service.archive(provider.row.id);
      } catch (error) {
        throw providerFailure(error);
      }
      send(response, 200, { removed: true, id });
      return true;
    }
    try {
      if (!integrationStore().remove(id)) {
        throw new HttpError(404, `integration instance ${id} does not exist`);
      }
      deleteMediaPlaylistsForIntegration(id);
      send(response, 200, { removed: true, id });
    } catch (error) {
      integrationFailure(error);
    }
    return true;
  }

  return false;
}
