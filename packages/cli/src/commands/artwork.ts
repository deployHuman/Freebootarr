/**
 * The artwork cache: what it holds, a bounded backfill, a prune.
 *
 * The three commands target the same routes the settings page uses, because the
 * dashboard action and the scripted one must not be two code paths. `fetch` and
 * `prune` are mutating, so the shared client's `--dry-run` prints the request
 * and sends nothing; an explicit `dryRun: false` is what applies the server's
 * own preview/apply distinction.
 */

import type { CommandDefinition } from "../command.js";
import type { ArtworkCacheResponse, ArtworkFetchResponse, ArtworkPruneResponse } from "../api-types.js";
import { humanBytes, keyValues } from "./helpers.js";

export const artworkCacheCommand: CommandDefinition = {
  name: "artwork cache",
  summary: "Report the artwork cache's size, freshness and free space.",
  mutates: false,
  endpoint: "GET /api/artwork/cache",
  args: [],
  example: "freebootarr artwork cache --json",
  async run({ client }) {
    const payload = await client.get<ArtworkCacheResponse>("/api/artwork/cache");
    const { cache } = payload;
    return {
      data: payload,
      table: keyValues([
        ["directory", cache.dir],
        ["enabled", String(cache.enabled)],
        ["writable", String(cache.writable)],
        ["images", String(cache.images)],
        ["size", humanBytes(cache.bytes)],
        ["oldest", cache.oldestFetchedAt ?? "—"],
        ["newest", cache.newestFetchedAt ?? "—"],
        ["free on the volume", cache.freeBytes === null ? "unknown" : humanBytes(cache.freeBytes)],
        ["ceiling", humanBytes(cache.maxTotalBytes)],
        ["retention days", String(cache.retentionDays)],
      ]),
      quiet: [cache.dir],
    };
  },
};

export const artworkFetchCommand: CommandDefinition = {
  name: "artwork fetch",
  summary: "Fetch missing provider artwork into the cache; --dry-run prints the request.",
  mutates: true,
  endpoint: "POST /api/artwork/cache/fetch",
  args: [
    {
      name: "--limit",
      required: false,
      type: "number",
      description: "how many missing images this run may fetch (server-bound)",
    },
  ],
  example: "freebootarr artwork fetch --limit 100 --json",
  async run({ client }, args) {
    const limit = args.number("--limit");
    const payload = await client.request<ArtworkFetchResponse>("POST", "/api/artwork/cache/fetch", {
      body: { dryRun: false, ...(limit === undefined ? {} : { limit }) },
    });
    return {
      data: payload,
      table: keyValues([
        ["requested", String(payload.requested)],
        ["fetched", String(payload.fetched)],
        ["failed", String(payload.failed)],
        ["bytes", humanBytes(payload.bytes)],
        ["limit", String(payload.limit)],
      ]),
      quiet: [String(payload.fetched)],
    };
  },
};

export const artworkPruneCommand: CommandDefinition = {
  name: "artwork prune",
  summary:
    "Remove expired artwork above the retention or size bound; referenced art is never removed. --dry-run prints the request.",
  mutates: true,
  endpoint: "POST /api/artwork/cache/prune",
  args: [],
  example: "freebootarr artwork prune --json",
  async run({ client }) {
    const payload = await client.request<ArtworkPruneResponse>("POST", "/api/artwork/cache/prune", {
      body: { dryRun: false },
    });
    return {
      data: payload,
      table: keyValues([
        ["images before", String(payload.images)],
        ["removed", String(payload.removed)],
        ["freed", humanBytes(payload.bytesFreed)],
        ["kept (referenced)", String(payload.keptReferenced)],
        ["remaining bytes", humanBytes(payload.bytes)],
      ]),
      quiet: [String(payload.removed)],
    };
  },
};
