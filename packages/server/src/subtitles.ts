/**
 * Subtitle routes.
 *
 * A router module: `handleSubtitles` returns true when it handled the request
 * and false otherwise. Provider ids are provider-facing identities, never a
 * second route per provider. A stored credential is never echoed; probes accept
 * a typed key and return only the provider's status and reason.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  fetchSubtitles,
  getSubtitleRunView,
  listSubtitleRunsView,
  lookupSubtitles,
  undoSubtitleRun,
  type ProviderProbeResult,
  type Settings,
  type SubtitleProvider,
  type SubtitleProviderAvailability,
} from "@freebootarr/core";
import {
  HttpError,
  integerParam,
  isRecord,
  queryValue,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { subtitleProviderSource } from "./subtitles-deps.js";

export interface SubtitleDeps {
  readonly providers?: ReadonlyMap<string, SubtitleProvider>;
  readonly unavailable?: readonly SubtitleProviderAvailability[];
  readonly providerOrder?: readonly string[];
  readonly probeKey?: (providerId: string, apiKey: string) => Promise<ProviderProbeResult>;
  readonly readSettings?: () => Settings;
  readonly now?: () => string;
}

export function defaultSubtitleDeps(): SubtitleDeps {
  return subtitleProviderSource();
}

function serviceOptions(deps: SubtitleDeps): Parameters<typeof fetchSubtitles>[1] {
  const source = deps.providers !== undefined ? deps : defaultSubtitleDeps();
  return {
    providers: source.providers ?? new Map(),
    ...(source.unavailable === undefined ? {} : { unavailable: source.unavailable }),
    ...(source.providerOrder === undefined ? {} : { providerOrder: source.providerOrder }),
    ...(deps.readSettings === undefined ? {} : { readSettings: deps.readSettings }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
}

function parseBoolean(raw: Record<string, unknown>, field: string): boolean | undefined {
  const value = raw[field];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new HttpError(400, `${field} must be true or false`);
  return value;
}

function parseStringArray(raw: Record<string, unknown>, field: string): string[] | undefined {
  const value = raw[field];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
    throw new HttpError(400, `${field} must be an array of non-empty strings`);
  }
  return [...new Set(value.map((entry) => (entry as string).trim()))];
}

function parseMediaType(raw: unknown): "movie" | "tv" | undefined {
  if (raw === undefined) return undefined;
  if (raw === "movie" || raw === "tv") return raw;
  throw new HttpError(400, "mediaType must be movie or tv");
}

export async function handleSubtitles(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: SubtitleDeps = defaultSubtitleDeps(),
  actor = "ui:local",
): Promise<boolean> {
  if (path !== "/api/subtitles" && !path.startsWith("/api/subtitles/")) return false;
  const options = serviceOptions(deps);

  if (path === "/api/subtitles/providers") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const unavailable = options.unavailable ?? [];
    const ids = new Set<string>([...(options.providers?.keys() ?? []), ...unavailable.map((entry) => entry.providerId)]);
    const providers = [...ids].map((id) => {
      const provider = options.providers?.get(id);
      const missing = unavailable.find((entry) => entry.providerId === id);
      return {
        id,
        label: provider?.label ?? id,
        available: provider !== undefined,
        reason: provider === undefined ? missing?.reason ?? "no provider is configured for it" : null,
      };
    });
    send(response, 200, {
      providers,
      configured: [...(options.providers?.keys() ?? [])],
      unavailable,
    });
    return true;
  }

  const probeMatch = /^\/api\/subtitles\/providers\/([^/]+)\/probe$/.exec(path);
  if (probeMatch !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const providerId = decodeURIComponent(probeMatch[1] ?? "");
    const body = await readJson(request);
    const raw = isRecord(body) ? body : {};
    if (raw.key !== undefined && (typeof raw.key !== "string" || raw.key.trim().length === 0)) {
      throw new HttpError(400, "key must be a non-empty string");
    }
    let result: ProviderProbeResult;
    if (typeof raw.key === "string") {
      if (options.providers === undefined || options.providers.size === 0) {
        const source = deps.probeKey ?? defaultSubtitleDeps().probeKey;
        if (source === undefined) throw new HttpError(400, "no subtitle provider can test an unsaved key");
        result = await source(providerId, raw.key.trim());
      } else {
        const probe = deps.probeKey ?? defaultSubtitleDeps().probeKey;
        if (probe === undefined) throw new HttpError(400, "no subtitle provider can test an unsaved key");
        result = await probe(providerId, raw.key.trim());
      }
    } else {
      const provider = options.providers?.get(providerId);
      if (provider === undefined) {
        throw new HttpError(503, `subtitle provider ${providerId} is not available`);
      }
      result = await provider.probe();
    }
    send(response, 200, {
      provider: providerId,
      ok: result.reason === null,
      status: result.status,
      reason: result.reason,
    });
    return true;
  }

  if (path === "/api/subtitles/lookup") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const catalogKey = queryValue(url, "catalogKey");
    const mediaPath = queryValue(url, "mediaPath");
    if (catalogKey === undefined && mediaPath === undefined) {
      throw new HttpError(400, "catalogKey or mediaPath is required");
    }
    const language = queryValue(url, "language");
    const report = await lookupSubtitles(
      {
        ...(catalogKey === undefined ? {} : { catalogKey }),
        ...(mediaPath === undefined ? {} : { mediaPath }),
        ...(language === undefined ? {} : { language }),
      },
      options,
    );
    send(response, 200, report);
    return true;
  }

  if (path === "/api/subtitles/fetch") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = isRecord(body) ? body : {};
    const dryRun = parseBoolean(raw, "dryRun") ?? true;
    const confirm = parseBoolean(raw, "confirm") ?? false;
    if (!dryRun && !confirm) {
      throw new HttpError(400, "applying a subtitle fetch requires confirm: true");
    }
    const catalogKeys = parseStringArray(raw, "catalogKeys");
    const mediaPaths = parseStringArray(raw, "mediaPaths");
    const languages = parseStringArray(raw, "languages");
    const mediaType = parseMediaType(raw.mediaType);
    const limit = raw.limit === undefined ? undefined : Number(raw.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
      throw new HttpError(400, "limit must be an integer between 1 and 500");
    }
    const offset = raw.offset === undefined ? undefined : Number(raw.offset);
    if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
      throw new HttpError(400, "offset must be a non-negative integer");
    }
    const maxDownloads = raw.maxDownloads === undefined ? undefined : Number(raw.maxDownloads);
    if (maxDownloads !== undefined && (!Number.isInteger(maxDownloads) || maxDownloads < 0)) {
      throw new HttpError(400, "maxDownloads must be a non-negative integer");
    }
    const report = await fetchSubtitles(
      {
        actor,
        dryRun,
        ...(catalogKeys === undefined ? {} : { catalogKeys }),
        ...(mediaPaths === undefined ? {} : { mediaPaths }),
        ...(languages === undefined ? {} : { languages }),
        ...(mediaType === undefined ? {} : { mediaType }),
        ...(limit === undefined ? {} : { limit }),
        ...(offset === undefined ? {} : { offset }),
        ...(maxDownloads === undefined ? {} : { maxDownloads }),
      },
      options,
    );
    send(response, 200, report);
    return true;
  }

  if (path === "/api/subtitles/runs") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const limit = integerParam(url, "limit") ?? 50;
    if (limit < 1 || limit > 500) throw new HttpError(400, "limit must be between 1 and 500");
    send(response, 200, { runs: listSubtitleRunsView(limit) });
    return true;
  }

  const runPath = /^\/api\/subtitles\/runs\/([^/]+)$/.exec(path);
  if (runPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const view = getSubtitleRunView(decodeURIComponent(runPath[1] ?? ""));
    if (view === null) throw new HttpError(404, "subtitle run not found");
    send(response, 200, view);
    return true;
  }

  const undoPath = /^\/api\/subtitles\/runs\/([^/]+)\/undo$/.exec(path);
  if (undoPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = await readJson(request);
    const raw = isRecord(body) ? body : {};
    const dryRun = parseBoolean(raw, "dryRun") ?? true;
    const confirm = parseBoolean(raw, "confirm") ?? false;
    if (!dryRun && !confirm) throw new HttpError(400, "undoing requires confirm: true");
    const report = await undoSubtitleRun(decodeURIComponent(undoPath[1] ?? ""), {
      dryRun,
      actor,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    send(response, 200, report);
    return true;
  }

  throw new HttpError(404, "not found");
}
