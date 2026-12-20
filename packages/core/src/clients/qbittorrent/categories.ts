/**
 * The category calls on qBittorrent's WebUI.
 *
 * qBittorrent matches categories case-sensitively. The cache that holds the
 * client's spelling lives on the client facade, while the read, create and edit
 * exchanges live here behind the session transport.
 */

import { asRecord } from "../../json.js";
import { asString, parseClientJson } from "../values.js";
import { readConfiguration } from "./configuration.js";
import {
  configurationFailure,
  refusal,
  RefusedAnswer,
  retryAfterMs,
} from "./responses.js";
import type { QbittorrentTransport } from "./session.js";

/** Category name to its save path; the default category's empty name is skipped. */
export async function readCategoryMap(
  transport: QbittorrentTransport,
): Promise<Map<string, string>> {
  const payload = parseClientJson(
    await readConfiguration(transport, "categories"),
    "the categories response",
  );
  const record = asRecord(payload);
  const map = new Map<string, string>();
  if (record !== null) {
    for (const [name, value] of Object.entries(record)) {
      if (name.length === 0) continue;
      const entry = asRecord(value);
      const path = entry === null ? "" : asString(entry["savePath"])?.trim() ?? "";
      map.set(name, path);
    }
  }
  return map;
}

/** POST the form; false when another writer created the category first (409). */
export async function createCategoryRequest(
  transport: QbittorrentTransport,
  name: string,
  savePath?: string,
): Promise<boolean> {
  const what = "creating the category";
  const form = new URLSearchParams({ category: name });
  if (savePath !== undefined && savePath.length > 0) form.set("savePath", savePath);
  try {
    const response = await transport.send(
      "/api/v2/torrents/createCategory",
      {
        method: "POST",
        body: form.toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        mutating: true,
      },
      what,
    );
    if (response.status === 200 || response.status === 201 || response.status === 204) {
      return true;
    }
    throw refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
  } catch (error) {
    if (error instanceof RefusedAnswer && error.status === 409) return false;
    throw configurationFailure(error, what);
  }
}

/** Move an existing category (Web API 2.1.0+); failures keep the configuration vocabulary. */
export async function editCategoryRequest(
  transport: QbittorrentTransport,
  name: string,
  savePath: string,
): Promise<void> {
  const what = "updating the category";
  const form = new URLSearchParams({ category: name, savePath });
  try {
    const response = await transport.send(
      "/api/v2/torrents/editCategory",
      {
        method: "POST",
        body: form.toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" },
        mutating: true,
      },
      what,
    );
    if (response.status !== 200 && response.status !== 201 && response.status !== 204) {
      throw refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
    }
  } catch (error) {
    throw configurationFailure(error, what);
  }
}
