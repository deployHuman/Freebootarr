/**
 * The API root, feature declaration, overview, diagnostics, logs and policy
 * routes.
 *
 * The dispatch order matters: `handleDashboard` sits between the overview and
 * diagnostics handlers in `app.ts`, so this module exports the before and after
 * halves separately instead of merging them.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  LOG_LEVELS,
  decisionStats,
  describeFingerprintTool,
  describeUnpackTool,
  detectRuntimeEnvironment,
  eventStats,
  logCounts,
  metadataPayloadCacheStats,
  queryLogs,
  systemInfo,
  userVersion,
  type MediaPolicy,
  type MediaType,
  type Policies,
} from "@freebootarr/core";
import {
  HttpError,
  integerParam,
  mediaTypeParam,
  queryValue,
  requireMethod,
  send,
} from "./http.js";
import { API_ENDPOINTS } from "./api-endpoints.js";
import { FEATURES, featureSummary } from "./features.js";
import { describeSecrets } from "./security.js";

export interface SystemRouteDeps {
  readonly policies: Policies;
}

function logLevelParam(url: URL, name: string): (typeof LOG_LEVELS)[number] | undefined {
  const raw = queryValue(url, name);
  if (raw === undefined) return undefined;
  const match = LOG_LEVELS.find((level) => level === raw);
  if (match === undefined) {
    throw new HttpError(400, `${name} must be one of ${LOG_LEVELS.join(", ")}`);
  }
  return match;
}

function describePolicy<TCandidate>(mediaType: MediaType, policy: MediaPolicy<TCandidate>) {
  return {
    mediaType,
    activeRater: policy.activeRater()?.id ?? null,
    raters: policy.raters().map((rater) => ({
      id: rater.id,
      version: rater.version,
      priority: rater.priority ?? 0,
    })),
    scorers: policy.scorers().map((scorer) => ({
      id: scorer.id,
      version: scorer.version,
      component: scorer.component,
      priority: scorer.priority ?? 0,
    })),
    validators: policy.validators().map((validator) => ({
      id: validator.id,
      version: validator.version,
      priority: validator.priority ?? 0,
    })),
  };
}

function describePolicies(policies: Policies) {
  return [
    describePolicy("tv", policies.tv),
    describePolicy("movie", policies.movie),
    describePolicy("music", policies.music),
  ];
}

/** Routes that precede the dashboard handler in dispatch order. */
export async function handleSystemRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: SystemRouteDeps,
): Promise<boolean> {
  if (path === "/api") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      name: "freebootarr-api",
      schema: userVersion(),
      endpoints: API_ENDPOINTS,
    });
    return true;
  }

  if (path === "/api/features") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      counts: featureSummary(),
      features: FEATURES,
      // The bounds every list route clamps to, and the reconnect cadence the
      // stream itself sends as an SSE `retry:` directive. Published so a client
      // offers a page size the server will not clamp and reconnects at the pace
      // the server asked for instead of inventing a curve.
      limits: {
        defaultLimit: CONFIG.list.defaultLimit.default,
        maxLimit: CONFIG.list.maxLimit.default,
      },
      stream: { retryMs: CONFIG.events.streamRetryMs.default },
    });
    return true;
  }

  if (path === "/api/overview") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const since = queryValue(url, "since");
    send(response, 200, {
      schema: userVersion(),
      decisions: decisionStats({ since, top: integerParam(url, "top") ?? 6 }),
      events: eventStats(),
      policies: describePolicies(deps.policies),
      features: featureSummary(),
      generatedAt: new Date().toISOString(),
    });
    return true;
  }

  return false;
}

/** Routes that follow the dashboard handler in dispatch order. */
export async function handleDiagnosticsRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: SystemRouteDeps,
): Promise<boolean> {
  if (path === "/api/diagnostics") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      system: systemInfo(),
      decisions: decisionStats({ top: 20 }),
      events: eventStats(),
      // Which unpacker this process would call, and its own version line: the
      // answer to "why was this archive refused" starts here.
      unpack: await describeUnpackTool(),
      // The fingerprint binary and its version, or the fact that it is absent.
      // A missing prerequisite is something a person can act on, not a 503.
      fingerprint: await describeFingerprintTool(),
      // Which key protects the stored credentials, and whether any row cannot
      // be decrypted. No value and no key material, ever.
      secrets: describeSecrets(),
      // What this process is running inside. A Desktop VM changes what a bind
      // means; a client should see that before it blames the mount.
      runtime: await detectRuntimeEnvironment(),
      // Provider payloads kept between lookups: rows, bytes and how many are
      // expired but still held as an outage fallback. No payload is ever shown.
      metadataCache: metadataPayloadCacheStats(),
    });
    return true;
  }

  if (path === "/api/logs" && method === "GET") {
    const records = queryLogs({
      level: logLevelParam(url, "level"),
      minLevel: logLevelParam(url, "minLevel"),
      module: queryValue(url, "module"),
      runId: queryValue(url, "runId"),
      subjectId: queryValue(url, "subjectId"),
      mediaType: mediaTypeParam(url),
      since: queryValue(url, "since"),
      until: queryValue(url, "until"),
      limit: integerParam(url, "limit"),
      offset: integerParam(url, "offset"),
    });
    send(response, 200, { logs: records });
    return true;
  }

  if (path === "/api/logs/stats") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, logCounts({ since: queryValue(url, "since") }));
    return true;
  }

  if (path === "/api/logs") {
    requireMethod(request, response, ["GET"]);
    return true;
  }

  if (path === "/api/policies") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, { policies: describePolicies(deps.policies) });
    return true;
  }

  return false;
}
