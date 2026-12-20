/**
 * Manage categories and inspect a qBittorrent provider or an older integration.
 * Grabs still go through acquisition, which uses the provider registry.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  QbittorrentIntegration,
  isClientState,
  type ClientState,
  type IntegrationInstanceView,
  type ProviderService,
  type QbittorrentQueueItem,
} from "@freebootarr/core";
import {
  HttpError,
  integerParam,
  objectBody,
  readJson,
  requireMethod,
  requireText,
  send,
} from "./http.js";
import {
  integrationFailure,
  integrationStore,
  qbitIntegrationForProvider,
  QBIT_PROVIDER_PREFIX,
} from "./integrations.js";

const LEGACY_PREFIX = "legacy:";

function normaliseSearch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function queueMatches(
  item: QbittorrentQueueItem,
  query: string | null,
  state: ClientState | null,
  category: string | null,
): boolean {
  if (state !== null && item.state !== state) return false;
  if (category !== null && (item.category ?? "").toLowerCase() !== category.toLowerCase()) return false;
  if (query === null) return true;
  const raw = query.trim().toLowerCase();
  if (raw.length >= 8 && item.id.toLowerCase().includes(raw)) return true;
  const tokens = normaliseSearch(query).split(" ").filter((token) => token.length > 0);
  if (tokens.length === 0) return true;
  const haystack = normaliseSearch([
    item.name,
    item.category ?? "",
    ...(item.tags ?? []),
  ].join(" "));
  return tokens.every((token) => haystack.includes(token));
}

function legacyClient(instance: IntegrationInstanceView): QbittorrentIntegration {
  if (instance.kind !== "qbittorrent") {
    throw new HttpError(
      400,
      `integration instance ${instance.name} is ${instance.kind}; this route needs qbittorrent`,
    );
  }
  const secret = integrationStore().apiKeyFor(instance.id);
  if (secret === null) {
    throw new HttpError(400, `integration instance ${instance.name} has no ${instance.secretLabel}`);
  }
  return new QbittorrentIntegration(instance, secret);
}

function qbitClient(id: string, providers: ProviderService | undefined): QbittorrentIntegration {
  if (id.startsWith(QBIT_PROVIDER_PREFIX)) {
    const providerId = requireText(id.slice(QBIT_PROVIDER_PREFIX.length), "provider id");
    const provider = providers?.get(providerId);
    if (providers === undefined || provider == null || provider.archived) {
      throw new HttpError(404, `provider ${providerId} does not exist`);
    }
    return qbitIntegrationForProvider(providers, provider);
  }

  const legacyOnly = id.startsWith(LEGACY_PREFIX);
  const key = legacyOnly ? requireText(id.slice(LEGACY_PREFIX.length), "integration id") : id;
  const legacy = integrationStore().get(key);
  const provider = legacyOnly ? null : providers?.get(key);
  if (providers !== undefined && provider != null && !provider.archived) {
    if (legacy !== null) {
      throw new HttpError(409, "the ID names both a provider and a legacy integration", {
        ids: [`${QBIT_PROVIDER_PREFIX}${key}`, `${LEGACY_PREFIX}${key}`],
      });
    }
    return qbitIntegrationForProvider(providers, provider);
  }
  if (legacy !== null) return legacyClient(legacy);
  throw new HttpError(404, `qBittorrent provider or integration ${key} does not exist`);
}

function decodeSegment(segment: string | undefined, what: string): string {
  let value: string;
  try {
    value = decodeURIComponent(segment ?? "");
  } catch {
    throw new HttpError(400, `the ${what} is not valid percent-encoding`);
  }
  return requireText(value, what);
}

function qbitId(segment: string | undefined): string {
  return decodeSegment(segment, "client ID");
}

const TORRENT_CATEGORY_ROUTE = /^\/api\/qbit\/([^/]+)\/torrents\/([^/]+)\/category$/;

async function torrentCategoryRequest(request: IncomingMessage): Promise<string> {
  const body = objectBody(await readJson(request));
  return requireText(body.category, "category");
}

interface CategoryRequest {
  readonly name: string;
  readonly savePath?: string;
}

async function categoryRequest(request: IncomingMessage): Promise<CategoryRequest> {
  const body = objectBody(await readJson(request));
  const name = requireText(body.name, "name");
  if (body.savePath === undefined || body.savePath === null) return { name };
  if (typeof body.savePath !== "string") {
    throw new HttpError(400, "savePath must be a string", { field: "savePath" });
  }
  const savePath = body.savePath.trim();
  return savePath.length > 0 ? { name, savePath } : { name };
}

export async function handleQbit(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  providers?: ProviderService,
): Promise<boolean> {
  const torrentRoute = TORRENT_CATEGORY_ROUTE.exec(path);
  if (torrentRoute !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = qbitId(torrentRoute[1]);
    try {
      const hash = decodeSegment(torrentRoute[2], "torrent hash");
      const category = await torrentCategoryRequest(request);
      const result = await qbitClient(id, providers).setTorrentCategory(hash, category);
      send(response, 200, { ok: true, ...result });
    } catch (error) {
      integrationFailure(error);
    }
    return true;
  }

  const route = /^\/api\/qbit\/([^/]+)\/(probe|categories|category\/ensure|queue)$/.exec(path);
  if (route === null) return false;

  const action = route[2];
  const allowed = action === "categories" ? ["GET", "POST"]
    : action === "category/ensure" ? ["POST"] : ["GET"];
  if (!requireMethod(request, response, allowed)) return true;

  const id = qbitId(route[1]);
  try {
    if (action === "queue") {
      // Bounded so one box with thousands of torrents cannot flood the page.
      const limit = integerParam(url, "limit") ?? CONFIG.integrations.queueLimit.default;
      const maxLimit = CONFIG.integrations.queueLimitMax.default;
      if (limit < 1 || limit > maxLimit) {
        throw new HttpError(400, `limit must be between 1 and ${maxLimit}`);
      }
      const rawQuery = url.searchParams.get("q")?.trim() ?? "";
      const rawState = url.searchParams.get("state")?.trim() ?? "";
      const rawCategory = url.searchParams.get("category")?.trim() ?? "";
      let state: ClientState | null = null;
      if (rawState !== "") {
        if (!isClientState(rawState)) {
          throw new HttpError(400, "state is not a known client state");
        }
        state = rawState;
      }
      const query = rawQuery === "" ? null : rawQuery;
      const category = rawCategory === "" ? null : rawCategory;
      const summary = await qbitClient(id, providers).queueSummary();
      const matching = summary.items.filter((item) => queueMatches(item, query, state, category));
      send(response, 200, {
        ...summary,
        matched: matching.length,
        items: matching.slice(0, limit),
        filters: { q: query, state, category },
      });
    } else {
      const client = qbitClient(id, providers);
      if (action === "probe") {
        send(response, 200, { ok: true, kind: "qbittorrent", ...await client.probe() });
      } else if (method === "GET") {
        const details = await client.categoryDetails();
        send(response, 200, { categories: details.map(({ name }) => name), details });
      } else {
        const body = await categoryRequest(request);
        const result = await client.ensureCategory(body.name, body.savePath);
        send(response, 200, { ok: true, ...result });
      }
    }
  } catch (error) {
    integrationFailure(error);
  }
  return true;
}
