/**
 * Connection test, MusicBrainz tenant, refresh, search, user listing and
 * favourites sync routes for one integration instance.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  effectiveSettings,
  IntegrationError,
  isFavouriteSource,
  syncFavouriteCandidates,
  type IntegrationInstanceView,
  type ProviderService,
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
} from "../http.js";
import { mediaServerClientOptions } from "../media-server-options.js";
import { errorResult, integrationFailure } from "./failure.js";
import { mediaServerFor, qbitRefusal, requireCapability } from "./media-server.js";
import {
  compatibilityProvider,
  findIntegration,
  integrationInstanceOr404,
  integrationStore,
  providerInstance,
  qbitIntegrationForProvider,
  type CompatibilityProvider,
} from "./store.js";
import { qbitTest, testIntegrationInstance } from "./testing.js";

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

export async function handleIntegrationConnectionRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  service: ProviderService | undefined,
  actor: string,
): Promise<boolean> {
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

  return false;
}
