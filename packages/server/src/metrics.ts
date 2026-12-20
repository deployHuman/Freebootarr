/**
 * `GET /metrics`, the scrape endpoint.
 *
 * Off unless `metrics.enabled` says otherwise, and off answers 404 rather than
 * 401 so a disabled endpoint does not advertise itself. When on, it uses the
 * same guard as the rest of the API: with authentication off the endpoint is as
 * open as every other route, and with it on the scraper must present a token —
 * one credential, revocable, and nothing new to store.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  collectMetrics,
  effectiveSettings,
  renderMetrics,
} from "@freebootarr/core";
import type { AuthGuard } from "./auth.js";
import {
  CACHE_CONTROL_NO_STORE,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_TYPE,
  JSON_MIME,
  requireMethod,
} from "./http.js";

export interface MetricsDeps {
  readonly auth: AuthGuard;
  /** Injected so a test can pin the process gauges. */
  readonly process?: { readonly rssBytes: number; readonly uptimeSeconds: number };
}

export function handleMetrics(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  deps: MetricsDeps,
): boolean {
  if (url.pathname !== "/metrics") return false;
  if (!requireMethod(request, response, ["GET"])) return true;

  if (!effectiveSettings().metrics.enabled) {
    response.statusCode = 404;
    response.setHeader(HEADER_CONTENT_TYPE, JSON_MIME);
    response.end(
      JSON.stringify({ error: { message: "metrics are disabled; set metrics.enabled to serve them" } }),
    );
    return true;
  }

  const outcome = deps.auth.require(request, url);
  if (deps.auth.deny(response, outcome)) return true;

  const snapshot = collectMetrics();
  const body = renderMetrics({
    ...snapshot,
    process: deps.process ?? {
      rssBytes: process.memoryUsage().rss,
      uptimeSeconds: Math.round(process.uptime()),
    },
  });

  response.statusCode = 200;
  response.setHeader(HEADER_CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8");
  response.setHeader(HEADER_CACHE_CONTROL, CACHE_CONTROL_NO_STORE);
  response.end(body);
  return true;
}
