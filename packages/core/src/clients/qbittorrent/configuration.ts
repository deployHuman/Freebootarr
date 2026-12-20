/**
 * The fixed WebUI configuration reads, sharing the download client's login.
 *
 * A wrong base URL answers 404 or redirects, while an outage answers 5xx; the
 * configuration refusals are translated here so callers can tell the two apart.
 */

import {
  configurationFailure,
  refusal,
  responseBody,
  retryAfterMs,
} from "./responses.js";
import type { QbittorrentTransport } from "./session.js";

export const CONFIGURATION_READS = {
  version: ["/api/v2/app/version", "reading the application version"],
  apiVersion: ["/api/v2/app/webapiVersion", "reading the Web API version"],
  preferences: ["/api/v2/app/preferences", "reading the preferences"],
  categories: ["/api/v2/torrents/categories", "reading the categories"],
} as const;

/** Fixed WebUI configuration reads, sharing the download client's login. */
export async function readConfiguration(
  transport: QbittorrentTransport,
  operation: keyof typeof CONFIGURATION_READS,
): Promise<string> {
  const [path, what] = CONFIGURATION_READS[operation];
  try {
    const response = await transport.send(path, { method: "GET" }, what);
    if (response.status !== 200) {
      throw refusal(response.status, retryAfterMs(response.headers.get("retry-after")), what);
    }
    return responseBody(response, what);
  } catch (error) {
    throw configurationFailure(error, what);
  }
}
