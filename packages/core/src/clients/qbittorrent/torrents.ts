/**
 * Torrent-level WebUI operations behind the session transport.
 *
 * Row parsing and item shaping live in mapping.ts; this module owns the calls
 * that list, fetch files for, re-file and delete a torrent, plus resolving the
 * id qBittorrent never returns from `torrents/add`.
 */

import type { HttpResponse } from "../../http/index.js";
import { normaliseTorrentHash } from "../../torrent/hash.js";
import {
  ClientError,
  type ClientFile,
  type RemoveOptions,
} from "../types.js";
import { parseClientJson } from "../values.js";
import { readTorrent, readTorrentFile, type TorrentRow } from "./mapping.js";
import {
  refusal,
  RefusedAnswer,
  responseBody,
  retryAfterMs,
} from "./responses.js";
import type { QbittorrentTransport } from "./session.js";

/** The wait between looks for a torrent the client has just accepted. */
const ADD_LOOKUP_DELAYS_MS = [0, 100, 300] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function listTorrentRows(
  transport: QbittorrentTransport,
  filter?: string,
): Promise<readonly TorrentRow[]> {
  const query =
    filter === undefined || filter.length === 0
      ? ""
      : `?hashes=${encodeURIComponent(filter)}`;
  const response = await transport.send(
    `/api/v2/torrents/info${query}`,
    { method: "GET" },
    "listing torrents",
  );
  const text = responseBody(response, "the torrent list");
  if (response.status !== 200) {
    throw refusal(
      response.status,
      retryAfterMs(response.headers.get("retry-after")),
      "listing torrents",
    );
  }

  const parsed = parseClientJson(text, "the torrent list");
  if (!Array.isArray(parsed)) {
    throw new ClientError("unavailable", "the client sent a torrent list that is not an array");
  }

  const rows: TorrentRow[] = [];
  for (const value of parsed) {
    const row = readTorrent(value);
    if (row !== null) rows.push(row);
  }
  return rows;
}

export async function listTorrentFiles(
  transport: QbittorrentTransport,
  hash: string,
): Promise<readonly ClientFile[]> {
  let response: HttpResponse;
  try {
    response = await transport.send(
      `/api/v2/torrents/files?hash=${encodeURIComponent(hash)}`,
      { method: "GET" },
      "listing torrent files",
    );
  } catch (error) {
    // A torrent removed between the listing and this call is absent, not an
    // outage: the next poll will simply not list it.
    if (error instanceof RefusedAnswer && error.status === 404) return [];
    throw error;
  }
  const text = responseBody(response, "the torrent file list");
  if (response.status !== 200) {
    throw refusal(
      response.status,
      retryAfterMs(response.headers.get("retry-after")),
      "listing torrent files",
    );
  }
  if (text.trim().length === 0) return [];

  const parsed = parseClientJson(text, "the torrent file list");
  if (!Array.isArray(parsed)) {
    throw new ClientError("unavailable", "the client sent a file list that is not an array");
  }

  const files: ClientFile[] = [];
  for (const value of parsed) {
    const file = readTorrentFile(value);
    if (file !== null) files.push(file);
  }
  return files;
}

/**
 * A hybrid torrent may be named by its v2 hash, which is not the id the
 * endpoint accepts, so an alias is resolved to the listed id first.
 */
async function resolveTorrentTarget(
  transport: QbittorrentTransport,
  hash: string,
): Promise<string> {
  if (hash.length !== 64) return hash;
  for (const row of await listTorrentRows(transport)) {
    if (row.hashes.has(hash)) return row.id;
  }
  return hash;
}

export async function setTorrentCategory(
  transport: QbittorrentTransport,
  hash: string,
  category: string,
): Promise<void> {
  const target = await resolveTorrentTarget(transport, hash);

  const form = new URLSearchParams({ hashes: target, category });
  const what = `moving ${target} to category ${category}`;
  const response = await transport.send(
    "/api/v2/torrents/setCategory",
    {
      method: "POST",
      body: form.toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      mutating: true,
    },
    what,
  );
  responseBody(response, "the set-category response");
  if (response.status !== 200) {
    throw refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
  }
}

export async function removeTorrent(
  transport: QbittorrentTransport,
  id: string,
  options: RemoveOptions,
): Promise<void> {
  // Only a hash is forwarded: `hashes=all` would delete every torrent the
  // client holds, and an id that is not a hash cannot name one.
  const hash = normaliseTorrentHash(id);
  if (hash === null) return;

  const target = await resolveTorrentTarget(transport, hash);

  const form = new URLSearchParams({
    hashes: target,
    deleteFiles: options.deleteFiles === true ? "true" : "false",
  });
  const response = await transport.send(
    "/api/v2/torrents/delete",
    {
      method: "POST",
      body: form.toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
    `removing ${target}`,
  );
  responseBody(response, "the remove response");
  // An unknown hash still answers 200, so removal needs no presence check.
  if (response.status !== 200) {
    throw refusal(
      response.status,
      retryAfterMs(response.headers.get("retry-after")),
      `removing ${target}`,
    );
  }
}

export async function removeTorrentTags(
  transport: QbittorrentTransport,
  id: string,
  tags: readonly string[],
): Promise<void> {
  const hash = normaliseTorrentHash(id);
  const removed = tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0);
  if (hash === null || removed.length === 0) return;

  const target = await resolveTorrentTarget(transport, hash);
  const form = new URLSearchParams({ hashes: target, tags: removed.join(",") });
  const what = `removing tags from ${target}`;
  const response = await transport.send(
    "/api/v2/torrents/removeTags",
    {
      method: "POST",
      body: form.toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      mutating: true,
    },
    what,
  );
  responseBody(response, "the remove-tags response");
  if (response.status !== 200) {
    throw refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
  }
}

export async function sendAddRequest(
  transport: QbittorrentTransport,
  outbound: {
    readonly body: string | Uint8Array;
    readonly headers: Readonly<Record<string, string>>;
  },
): Promise<HttpResponse> {
  try {
    return await transport.send(
      "/api/v2/torrents/add",
      {
        method: "POST",
        body: outbound.body,
        headers: outbound.headers,
        mutating: true,
      },
      "adding a torrent",
    );
  } catch (error) {
    if (error instanceof RefusedAnswer && (error.status === 415 || error.status === 409)) {
      throw new ClientError(
        "rejected",
        `the client refused the torrent (HTTP ${error.status})`,
      );
    }
    throw error;
  }
}

export async function resolveAddedId(
  transport: QbittorrentTransport,
  hash: string | null,
  before: readonly TorrentRow[],
  name: string | undefined,
  tags: readonly string[] | undefined,
): Promise<string> {
  const known = new Set(before.map((row) => row.id));

  for (const [attempt, delayMs] of ADD_LOOKUP_DELAYS_MS.entries()) {
    if (delayMs > 0) await sleep(delayMs);
    const rows = await listTorrentRows(transport);

    if (hash !== null) {
      for (const row of rows) {
        if (row.hashes.has(hash)) return row.id;
      }
      if (attempt < ADD_LOOKUP_DELAYS_MS.length - 1) continue;
      // The client accepted the hash, so it is the id even when the client
      // has not indexed the torrent yet. That also means the next poll may
      // legitimately see no job yet, which the manager must tolerate.
      return hash;
    }

    const fresh = rows.filter((row) => !known.has(row.id));
    const only = fresh.length === 1 ? fresh[0] : undefined;
    if (only !== undefined) return only.id;
    // A payload add has no link to match. The marker the manager planted in
    // the tags is the identity it wrote, so it beats a title the client may
    // rewrite.
    const tagged =
      tags === undefined || tags.length === 0
        ? []
        : fresh.filter((row) => tags.some((tag) => row.tags.includes(tag)));
    const byTag = tagged.length === 1 ? tagged[0] : undefined;
    if (byTag !== undefined) return byTag.id;
    const named = fresh.filter((row) => row.name === name);
    const byName = named.length === 1 ? named[0] : undefined;
    if (byName !== undefined) return byName.id;
  }

  // The job may exist; the adapter just cannot name it. That is an unknown
  // outcome, which the manager must never retry as a refusal.
  throw new ClientError(
    "unavailable",
    "the client accepted the link but did not name the new torrent",
  );
}
