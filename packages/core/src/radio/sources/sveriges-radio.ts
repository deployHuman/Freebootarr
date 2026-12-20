/**
 * Sveriges Radio: station catalogue and per-channel playlist evidence.
 *
 * The only built-in source that currently provides play history. Its channel
 * ids are broadcast-specific numbers, so they are always wrapped in an
 * `sr:<id>` station reference at the boundary.
 */

import { HttpError } from "../../http/index.js";
import { isRecord } from "../../json.js";
import { radioHttpClient, normalizeRadioBaseUrl, type RadioHttpOptions } from "../http.js";
import { formatRadioStationRef } from "../refs.js";
import type {
  RadioCataloguePort,
  RadioEvidencePort,
  RadioPlay,
  RadioPlayWindow,
  RadioSource,
  RadioStation,
  RadioStationQuery,
  RadioStationRef,
} from "../types.js";

export interface SverigesRadioOptions extends RadioHttpOptions {
  readonly baseUrl?: string;
}

interface RadioChannel {
  readonly id: number;
  readonly name: string;
  readonly type: string;
  readonly homepage: string;
}

const SOURCE_ID = "sr";
const SOURCE_LABEL = "Sveriges Radio";
const COUNTRY = "SE";
const LANGUAGE = "sv";
const DEFAULT_BASE_URL = "https://api.sr.se/api/v2";
const MAX_CHANNEL_PAGES = 20;
const PAGE_SIZE = 100;

export function createSverigesRadioSource(
  options: SverigesRadioOptions = {},
): RadioSource {
  const baseUrl = normalizeRadioBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  const http = radioHttpClient(baseUrl, options);

  async function fetchChannels(): Promise<readonly RadioChannel[]> {
    const channels: RadioChannel[] = [];
    const seen = new Set<number>();
    for (let page = 1; page <= MAX_CHANNEL_PAGES; page += 1) {
      const payload = await http.getJson(
        `channels?format=json&size=${PAGE_SIZE}&page=${page}`,
      );
      const rows =
        isRecord(payload) && Array.isArray(payload.channels) ? payload.channels : null;
      if (rows === null) {
        throw new HttpError(
          "invalid-response",
          "Sveriges Radio channels answered without a channels array",
        );
      }
      for (const row of rows) {
        if (!isRecord(row)) continue;
        const id =
          typeof row.id === "number" && Number.isInteger(row.id) && row.id > 0
            ? row.id
            : null;
        const name = typeof row.name === "string" ? row.name.trim() : "";
        if (id === null || name.length === 0 || seen.has(id)) continue;
        seen.add(id);
        const type = typeof row.channeltype === "string" ? row.channeltype.trim() : "";
        const homepage = typeof row.siteurl === "string" ? row.siteurl.trim() : "";
        channels.push({ id, name, type, homepage });
      }
      const pagination =
        isRecord(payload) && isRecord(payload.pagination) ? payload.pagination : null;
      const totalPages =
        pagination !== null &&
        typeof pagination.totalpages === "number" &&
        Number.isFinite(pagination.totalpages)
          ? Math.trunc(pagination.totalpages)
          : 1;
      if (rows.length === 0 || page >= totalPages) break;
    }
    return channels;
  }

  function stationOf(channel: RadioChannel): RadioStation {
    const id = String(channel.id);
    return {
      ref: formatRadioStationRef(SOURCE_ID, id),
      source: SOURCE_ID,
      id,
      name: channel.name,
      country: COUNTRY,
      language: LANGUAGE,
      type: channel.type,
      tags: [],
      homepage: channel.homepage,
    };
  }

  const catalogue: RadioCataloguePort = {
    async listStations(query: RadioStationQuery): Promise<readonly RadioStation[]> {
      if (query.country !== undefined && query.country.length > 0 && query.country !== COUNTRY) {
        return [];
      }
      const search = query.search?.trim().toLowerCase() ?? "";
      const channels = await fetchChannels();
      const filtered =
        search.length === 0
          ? channels
          : channels.filter(
              (channel) =>
                channel.name.toLowerCase().includes(search) ||
                channel.type.toLowerCase().includes(search),
            );
      return filtered.slice(0, Math.max(1, Math.trunc(query.limit))).map(stationOf);
    },

    async resolveStations(ids: readonly string[]): Promise<ReadonlyMap<string, RadioStation>> {
      if (ids.length === 0) return new Map();
      const wanted = new Set(ids);
      const channels = await fetchChannels();
      const resolved = new Map<string, RadioStation>();
      for (const channel of channels) {
        const id = String(channel.id);
        if (!wanted.has(id)) continue;
        const station = stationOf(channel);
        resolved.set(station.ref, station);
      }
      return resolved;
    },
  };

  const evidence: RadioEvidencePort = {
    async fetchPlays(
      ref: RadioStationRef,
      window: RadioPlayWindow,
    ): Promise<readonly RadioPlay[]> {
      if (!/^\d+$/.test(ref.id)) {
        throw new TypeError(`Sveriges Radio station id must be numeric (got "${ref.id}")`);
      }
      const horizon = window.now.getTime() - window.hours * 3_600_000;
      const payload = await http.getJson(
        `playlists/getplaylistbychannelid?id=${ref.id}&size=100&format=json`,
      );
      if (!isRecord(payload) || !Array.isArray(payload.song)) {
        throw new HttpError(
          "invalid-response",
          "Sveriges Radio playlist answered without a song array",
        );
      }
      const plays: RadioPlay[] = [];
      for (const song of payload.song) {
        const play = readPlay(song, horizon);
        if (play !== null) plays.push(play);
      }
      return plays;
    },
  };

  return {
    id: SOURCE_ID,
    label: SOURCE_LABEL,
    countries: [COUNTRY],
    catalogue,
    evidence,
  };
}

function readPlay(value: unknown, horizon: number): RadioPlay | null {
  if (!isRecord(value)) return null;
  const artist = typeof value.artist === "string" ? value.artist.trim() : "";
  if (artist.length === 0) return null;

  const stamp = typeof value.starttimeutc === "string" ? value.starttimeutc : "";
  const match = /(\d{9,})/.exec(stamp);
  let playedAt = "";
  if (match !== null) {
    const milliseconds = Number(match[1]);
    if (!Number.isFinite(milliseconds) || milliseconds < horizon) return null;
    playedAt = new Date(milliseconds).toISOString();
  }
  return { artist, playedAt };
}
