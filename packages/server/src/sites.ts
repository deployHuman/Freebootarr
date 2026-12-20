/**
 * Site read routes.
 *
 * A router module like `search.ts` and `providers.ts`: `handleSites` returns
 * true when it handled the request and false otherwise, so `app.ts` mounts it
 * with one line and this file knows nothing else about the HTTP surface.
 *
 * One route, `GET /api/sites`, because the Sites screen needs a stable
 * shape it does not have to assemble from three generic provider endpoints: the
 * rows of kind `site`, joined to the implementation descriptor that names
 * the protocol. The same answer carries `categories`, the canonical category
 * catalogue derived from the core tree, so the Settings category picker reads
 * one server-owned list instead of keeping its own copy of ids and labels.
 *
 * The row is called a site because that is what a person configures; the
 * adapter it builds is still an `Indexer`, which is the role this process
 * performs when it searches. Everything below that says "indexer" names the
 * engine, not the row.
 *
 * What this route deliberately does **not** do is probe. Live capabilities —
 * search modes, supported parameters, limits and the tracker's category list —
 * are negotiated from the indexer's own caps document, which is a network
 * request. A list endpoint that probed every site would turn one page load
 * into a fan-out to every tracker, fail slowly, and make a dead tracker look
 * like a broken dashboard. The response names the existing per-row probe
 * (`POST /api/providers/:id/test`) instead.
 *
 * The one opt-in exception is `?capabilities=true`: it adds each row's
 * `capabilitiesStatus`. An adapter with a snapshot reports what the process
 * already holds (in memory, or restored from the durable row), with its
 * freshness, limits, declared parameters and `pagination`. An adapter that
 * declares its capabilities statically — Knaben, and every definition-backed
 * site — reports them directly as `status: "declared"` without fetching
 * anything. The snapshot path is the **only** path in this module that may
 * reach a tracker, and only on a cold miss; a tracker that does not answer
 * becomes `status: "none"` on that row instead of failing the request. `test()`
 * is never called here: a live probe stays `POST /api/providers/:id/test`.
 *
 * The backend is a structural port, not the core `ProviderService`, so the
 * module is testable with a stub. `defaultSiteDeps()` builds the process
 * service lazily; `app.ts` should pass its own instance so one process has one
 * registry, as it does for `providers.ts`.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  messageOf,
  CATEGORY_CATALOGUE,
  type Indexer,
  type IndexerCapabilities,
  type ProviderImplementation,
  type ProviderKind,
  type ProviderView,
} from "@freebootarr/core";
import { booleanParam, HttpError, requireMethod, send } from "./http.js";
import { defaultProviderService } from "./default-provider-service.js";

/** The slice of the registry this module reads. `ProviderService` satisfies it. */
export interface SiteBackend {
  list(filter: { kind?: ProviderKind; includeArchived?: boolean }): readonly ProviderView[];
  implementations(kind?: ProviderKind): readonly ProviderImplementation[];
  /**
   * Builds the live adapter for one row, or null when it cannot be built.
   * Optional so a list-only stub stays valid; `?capabilities=true` reports a
   * per-row `none` when the backend cannot build adapters. A test supplies a
   * fake here and never touches the network or the database.
   */
  indexer?(id: string): Indexer | null;
}

export interface SiteDeps {
  readonly backend: SiteBackend;
}

export function defaultSiteDeps(): SiteDeps {
  return {
    backend: {
      list: (filter) => defaultProviderService().list(filter),
      implementations: (kind) => defaultProviderService().implementations(kind),
      indexer: (id) => {
        const built = defaultProviderService().instantiate(id);
        if (built === null) return null;
        if (built.kind !== "indexer") {
          throw new Error(`provider ${id} is not an indexer`);
        }
        return built.indexer;
      },
    },
  };
}

/** One row's capability report, exactly as `?capabilities=true` adds it. */
export interface SiteCapabilitiesReport {
  /**
   * `fresh`/`stale` are a fetched snapshot; `declared` is a stateless adapter's
   * own declaration (no fetch, no fetch time); `none` means nothing is known.
   */
  readonly status: "fresh" | "stale" | "declared" | "none";
  readonly capabilities: IndexerCapabilities | null;
  /** Epoch ms of the last successful fetch; null for `declared` and `none`. */
  readonly fetchedAt: number | null;
  readonly lastError: string | null;
}

function noSnapshot(reason: string): SiteCapabilitiesReport {
  return { status: "none", capabilities: null, fetchedAt: null, lastError: reason };
}

/**
 * Reads one row's snapshot. Never `test()`: the point of this surface is the
 * last-known-good answer, not a new probe. Every failure is confined to the
 * row it belongs to, because one dead tracker must not fail the page.
 */
async function snapshotOf(deps: SiteDeps, id: string): Promise<SiteCapabilitiesReport> {
  const build = deps.backend.indexer?.bind(deps.backend);
  if (build === undefined) {
    return noSnapshot("this backend does not build indexer adapters");
  }

  let indexer: Indexer | null;
  try {
    indexer = build(id);
  } catch (error) {
    // An implementation this build cannot build, or a secret that no longer
    // opens: the message names the cause, and the row says `none`.
    return noSnapshot(messageOf(error));
  }
  if (indexer === null) {
    return noSnapshot(`indexer ${id} could not be built; see the row's availability`);
  }
  if (indexer.capabilitiesStatus === undefined) {
    // A stateless adapter declares its capabilities instead of fetching a caps
    // document; reading the declaration needs no network and has no freshness.
    try {
      return {
        status: "declared",
        capabilities: await indexer.capabilities(),
        fetchedAt: null,
        lastError: null,
      };
    } catch (error) {
      return noSnapshot(messageOf(error));
    }
  }

  try {
    const status = await indexer.capabilitiesStatus();
    return {
      status: status.stale ? "stale" : "fresh",
      capabilities: status.capabilities,
      fetchedAt: status.fetchedAt,
      lastError: status.lastError,
    };
  } catch (error) {
    // Nothing cached and the caps endpoint did not answer: a fact about this
    // row, not a reason to fail the list.
    return noSnapshot(messageOf(error));
  }
}

/**
 * One row, field by field. `settings` is the registry's non-secret view and
 * `secrets` is deliberately absent: the listing carries masks and a flag, never
 * a value that could be echoed.
 */
interface SiteView {
  readonly id: string;
  readonly name: string;
  readonly implementation: string;
  readonly implementationLabel: string | null;
  readonly enabled: boolean;
  readonly archived: boolean;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly protocol: string | null;
  readonly privacy: string | null;
  readonly catalogueId: string | null;
  readonly requiresDefinition: boolean;
  readonly suggestedDomains: readonly string[];
  readonly settings: Readonly<Record<string, unknown>>;
  readonly hasSecrets: boolean;
  readonly updatedAt: string;
}

function siteView(
  row: ProviderView,
  implementation: ProviderImplementation | undefined,
): SiteView {
  return {
    id: row.id,
    name: row.name,
    implementation: row.implementation,
    implementationLabel: implementation?.label ?? null,
    enabled: row.enabled,
    archived: row.archived,
    available: row.available,
    unavailableReason: row.unavailableReason,
    protocol: implementation?.protocol ?? null,
    privacy: implementation?.privacy ?? null,
    catalogueId: implementation?.catalogueId ?? null,
    requiresDefinition: implementation?.requiresDefinition ?? false,
    suggestedDomains: implementation?.suggestedDomains ?? [],
    settings: row.settings,
    hasSecrets: row.hasSecrets,
    updatedAt: row.updatedAt,
  };
}

export async function handleSites(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: SiteDeps = defaultSiteDeps(),
): Promise<boolean> {
  if (path !== "/api/sites" && !path.startsWith("/api/sites/")) return false;

  if (path !== "/api/sites") {
    // `/api/sites/...` is ours even when the shape is unknown; a 404 here is
    // more honest than letting the parent answer for a typo'd sub-route.
    throw new HttpError(404, "not found");
  }

  // The 405 was written by the helper; returning true says "handled".
  if (!requireMethod(request, response, ["GET"])) return true;

  const includeArchived = booleanParam(url, "includeArchived") === true;
  const enabled = booleanParam(url, "enabled");
  const withCapabilities = booleanParam(url, "capabilities") === true;

  const implementations = deps.backend.implementations("site");
  const byId = new Map(implementations.map((implementation) => [implementation.id, implementation]));

  const rows = deps.backend
    .list({ kind: "site", includeArchived })
    .filter((row) => enabled === undefined || row.enabled === enabled)
    .map((row) => siteView(row, byId.get(row.implementation)));

  // Without the query parameter this is the same array as before: no field is
  // added, so the response stays byte-identical to the list endpoint's.
  const sites = withCapabilities
    ? await Promise.all(
        rows.map(async (row) => ({
          ...row,
          capabilitiesStatus: await snapshotOf(deps, row.id),
        })),
      )
    : rows;

  send(response, 200, {
    sites,
    count: sites.length,
    categories: CATEGORY_CATALOGUE,
    probe: {
      method: "POST",
      path: "/api/providers/:id/test",
      note: withCapabilities
        ? "Capability reports are last-known-good snapshots, or an adapter's own declaration when it has no caps document: ?capabilities=true reads what this process holds and may fetch a caps document on a cold miss. A tracker that does not answer is reported on its row as none, not as a failed request."
        : "Search modes, supported parameters, limits and canonical categories come from the adapter's declared or fetched caps document. List endpoints do not probe; ask for one indexer.",
    },
    search: { method: "GET", path: "/api/search" },
  });

  return true;
}
