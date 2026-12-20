/**
 * Radio catalogue routes for Settings → Radio evidence.
 *
 * The registry owns source routing and caching; this module is the HTTP face:
 * validated query parsing, cache-free JSON responses, and turning a provider
 * failure into 503/502 instead of an empty station list.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  HttpError as TransportError,
  createDefaultRadioRegistry,
  type RadioRegistry,
  type RadioResolveResult,
  type RadioSourceSummary,
  type RadioStation,
  type RadioStationQuery,
} from "@freebootarr/core";

import {
  HttpError,
  integerParam,
  queryValue,
  requireMethod,
  send,
} from "./http.js";

export interface RadioDeps {
  sources(): readonly RadioSourceSummary[];
  listStations(
    sourceId: string,
    query: RadioStationQuery,
  ): Promise<readonly RadioStation[]>;
  resolveStations(refs: readonly string[]): Promise<RadioResolveResult>;
}

let registry: RadioRegistry | null = null;

export function defaultRadioDeps(): RadioDeps {
  const getRegistry = (): RadioRegistry => (registry ??= createDefaultRadioRegistry());
  return {
    sources: () => getRegistry().listSources(),
    listStations: (sourceId, query) => getRegistry().listStations(sourceId, query),
    resolveStations: (refs) => getRegistry().resolveStations(refs),
  };
}

/** Test seam; clears the process-wide registry and its station cache. */
export function resetRadioRegistry(): void {
  registry = null;
}

export async function handleRadio(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: RadioDeps,
): Promise<boolean> {
  if (path === "/api/radio/sources") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { sources: deps.sources() });
    return true;
  }

  if (path === "/api/radio/stations") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const source = queryValue(url, "source")?.trim() ?? "";
    if (source.length === 0) throw new HttpError(400, "source is required");
    const query = stationQuery(url);
    try {
      const stations = await deps.listStations(source, query);
      send(response, 200, { source, stations });
    } catch (error) {
      throw mapRadioError(error, `Radio source ${source}`);
    }
    return true;
  }

  if (path === "/api/radio/resolve") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const raw = queryValue(url, "refs")?.trim() ?? "";
    const refs = raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (refs.length === 0) throw new HttpError(400, "refs is required");
    const maxRefs = CONFIG.radio.stationLimitMax.default;
    if (refs.length > maxRefs) {
      throw new HttpError(400, `at most ${maxRefs} station refs may be resolved at once`);
    }
    try {
      const result = await deps.resolveStations(refs);
      send(response, 200, {
        stations: [...result.stations.values()],
        failures: result.failures,
      });
    } catch (error) {
      throw mapRadioError(error, "Radio source");
    }
    return true;
  }

  return false;
}

function stationQuery(url: URL): RadioStationQuery {
  const rawCountry = queryValue(url, "country")?.trim() ?? "";
  let country = "";
  if (rawCountry.length > 0) {
    if (!/^[A-Za-z]{2}$/.test(rawCountry)) {
      throw new HttpError(400, "country must be a two-letter ISO 3166-1 code");
    }
    country = rawCountry.toUpperCase();
  }

  const rawLanguage = queryValue(url, "language")?.trim() ?? "";
  if (rawLanguage.length > 0 && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(rawLanguage)) {
    throw new HttpError(400, "language must be a BCP-47 language tag");
  }

  const search = queryValue(url, "q")?.trim() ?? "";
  const requestedLimit = integerParam(url, "limit");
  const limit =
    requestedLimit === undefined
      ? CONFIG.radio.stationLimit.default
      : Math.min(Math.max(requestedLimit, 1), CONFIG.radio.stationLimitMax.default);

  return {
    ...(country.length > 0 ? { country } : {}),
    ...(rawLanguage.length > 0 ? { language: rawLanguage } : {}),
    ...(search.length > 0 ? { search } : {}),
    limit,
  };
}

function mapRadioError(error: unknown, label: string): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof RangeError) return new HttpError(400, error.message);
  if (TransportError.is(error)) {
    const status = error.kind === "invalid-response" ? 502 : 503;
    return new HttpError(status, `${label} is unavailable: ${error.message}`, {
      kind: error.kind,
    });
  }
  const message = error instanceof Error ? error.message : "unknown failure";
  return new HttpError(503, `${label} is unavailable: ${message}`);
}
