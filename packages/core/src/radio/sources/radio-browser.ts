/**
 * Radio Browser: the global station directory.
 *
 * Radio Browser lists stations by name, country, language and tags, and
 * exposes a stable `stationuuid` per station. It does not publish play history,
 * so this source has a catalogue port and no evidence port.
 */

import { resolveSrv } from "node:dns/promises";
import { HttpError } from "../../http/index.js";
import { isRecord } from "../../json.js";
import { RADIO_STATION_ID_PATTERN, formatRadioStationRef } from "../refs.js";
import {
  radioHttpClient,
  normalizeRadioBaseUrl,
  type RadioHttpOptions,
} from "../http.js";
import type {
  RadioCataloguePort,
  RadioSource,
  RadioStation,
  RadioStationQuery,
} from "../types.js";

export interface RadioBrowserOptions extends RadioHttpOptions {
  /** Explicit mirror roots; tests use one local fake instead of DNS. */
  readonly mirrors?: readonly string[];
  /** Test seam for mirror discovery; production resolves the SRV record. */
  readonly resolveMirrors?: () => Promise<readonly string[]>;
}

const SOURCE_ID = "radio-browser";
const SOURCE_LABEL = "Radio Browser";
const FALLBACK_MIRROR = "https://all.api.radio-browser.info";
const MIRROR_SERVICE = "_api._tcp.radio-browser.info";

export function createRadioBrowserSource(
  options: RadioBrowserOptions = {},
): RadioSource {
  const clients = new Map<string, ReturnType<typeof radioHttpClient>>();
  let discovered: Promise<readonly string[]> | null = null;

  function clientFor(mirror: string) {
    const root = normalizeRadioBaseUrl(mirror);
    let client = clients.get(root);
    if (client === undefined) {
      client = radioHttpClient(root, options);
      clients.set(root, client);
    }
    return client;
  }

  async function mirrorUrls(): Promise<readonly string[]> {
    if (options.mirrors !== undefined && options.mirrors.length > 0) return options.mirrors;
    if (options.resolveMirrors !== undefined) {
      const resolved = await options.resolveMirrors();
      if (resolved.length > 0) return resolved;
    }
    discovered ??= discoverMirrors();
    return discovered;
  }

  async function requestJson(path: string): Promise<unknown> {
    const mirrors = await mirrorUrls();
    let lastError: unknown = null;
    for (const mirror of mirrors) {
      try {
        return await clientFor(mirror).getJson(path);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError instanceof Error) throw lastError;
    throw new HttpError("unreachable", "Radio Browser has no reachable mirror");
  }

  async function search(query: URLSearchParams): Promise<unknown[]> {
    const payload = await requestJson(`json/stations/search?${query.toString()}`);
    if (!Array.isArray(payload)) {
      throw new HttpError(
        "invalid-response",
        "Radio Browser answered without a station array",
      );
    }
    const rows: unknown[] = payload;
    return rows;
  }

  async function stationsFor(query: URLSearchParams): Promise<readonly RadioStation[]> {
    const rows = await search(query);
    const stations: RadioStation[] = [];
    for (const row of rows) {
      const station = stationOf(row);
      if (station !== null) stations.push(station);
    }
    return stations;
  }

  const catalogue: RadioCataloguePort = {
    async listStations(query: RadioStationQuery): Promise<readonly RadioStation[]> {
      const params = new URLSearchParams({
        hidebroken: "true",
        order: "votes",
        reverse: "true",
        limit: String(Math.max(1, Math.trunc(query.limit))),
      });
      if (query.country !== undefined && query.country.length > 0) {
        params.set("countrycode", query.country.toUpperCase());
      }
      const language = primaryLanguage(query.language);
      if (language.length > 0) params.set("languagecodes", language);
      const searchTerm = query.search?.trim() ?? "";
      if (searchTerm.length > 0) params.set("name", searchTerm);

      let stations = await stationsFor(params);
      if (stations.length === 0 && language.length > 0) {
        // A missing language tag must not hide a station that is otherwise in
        // the right country; widen to the country/name query once.
        params.delete("languagecodes");
        stations = await stationsFor(params);
      }
      return stations;
    },

    async resolveStations(ids: readonly string[]): Promise<ReadonlyMap<string, RadioStation>> {
      if (ids.length === 0) return new Map();
      const payload = await requestJson(
        `json/stations/byuuid?uuids=${encodeURIComponent(ids.join(","))}`,
      );
      if (!Array.isArray(payload)) {
        throw new HttpError(
          "invalid-response",
          "Radio Browser answered without a station array",
        );
      }
      const resolved = new Map<string, RadioStation>();
      for (const row of payload) {
        const station = stationOf(row);
        if (station !== null) resolved.set(station.ref, station);
      }
      return resolved;
    },
  };

  return {
    id: SOURCE_ID,
    label: SOURCE_LABEL,
    countries: [],
    catalogue,
  };
}

async function discoverMirrors(): Promise<readonly string[]> {
  try {
    const records = await resolveSrv(MIRROR_SERVICE);
    const urls = records
      .slice()
      .sort(
        (left, right) =>
          left.priority - right.priority || right.weight - left.weight,
      )
      .map((record) => `https://${record.name.replace(/\.+$/, "")}`);
    if (urls.length > 0) return urls;
  } catch {
    // DNS SRV can be unavailable on a small network; the round-robin alias is
    // still a documented mirror discovery path.
  }
  return [FALLBACK_MIRROR];
}

function stationOf(row: unknown): RadioStation | null {
  if (!isRecord(row)) return null;
  const id = typeof row.stationuuid === "string" ? row.stationuuid.trim() : "";
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (id.length === 0 || name.length === 0 || !RADIO_STATION_ID_PATTERN.test(id)) {
    return null;
  }
  const country =
    typeof row.countrycode === "string" ? row.countrycode.trim().toUpperCase() : "";
  const languageCodes =
    typeof row.languagecodes === "string"
      ? row.languagecodes
          .split(",")
          .map((entry) => entry.trim().toLowerCase())
          .filter((entry) => entry.length > 0)
      : [];
  const tags =
    typeof row.tags === "string"
      ? row.tags
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : [];
  const codec = typeof row.codec === "string" ? row.codec.trim() : "";
  const bitrate =
    typeof row.bitrate === "number" && Number.isFinite(row.bitrate) && row.bitrate > 0
      ? `${row.bitrate} kbps`
      : "";
  const type = [codec, bitrate].filter((part) => part.length > 0).join(" ");
  const homepage = typeof row.homepage === "string" ? row.homepage.trim() : "";
  return {
    ref: formatRadioStationRef(SOURCE_ID, id),
    source: SOURCE_ID,
    id,
    name,
    country,
    language: languageCodes[0] ?? "",
    type,
    tags,
    homepage,
  };
}

function primaryLanguage(value: string | undefined): string {
  if (value === undefined) return "";
  return value.trim().split("-")[0]?.toLowerCase() ?? "";
}
