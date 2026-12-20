/**
 * Wanted / discovery routes.
 *
 * A router module, not part of `app.ts`: `handleWanted` returns true when it
 * handled the request and false otherwise, so the parent can mount it without
 * this file knowing the rest of the HTTP surface.
 *
 * A domain with no sources is not an error. `POST /api/wanted/run` returns 200
 * with a report whose `note` says "no sources configured", because the movie
 * and TV domains exist before their metadata source does.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  SETTING_SPECS,
  acquisitionEnabled,
  catalogKeyOfWanted,
  createMovieDomain,
  createMusicDiscoveryDomain,
  createTvDomain,
  effectiveSettings,
  isMediaType,
  isWantedQuality,
  isWantedScope,
  isWantedState,
  mediaAcquireEnabled,
  mediaEnabled,
  mediaQualityGate,
  mediaWantedLimits,
  runDiscovery,
  runWantedAcquire,
  selectSubjectMetadataByKeys,
  WANTED_BULK_ACTION,
  WANTED_QUALITY_BEST,
  WANTED_QUALITY_DEFAULT,
  MUSIC_RELEASE_DOMAIN_ID,
  WANTED_SCOPES,
  WANTED_STATE,
  WANTED_STATES,
  WANTED_TRANSITIONS,
  WantedCapError,
  WantedRegistry,
  WantedStore,
  type MediaType,
  type SearchRequest,
  type WantedAcquireGrabInput,
  type WantedAcquireGrabResult,
  type WantedAcquireReport,
  type WantedAcquireSearchResult,
  type WantedBulkSelection,
  type WantedQuality,
  type WantedScope,
  type WantedState,
} from "@freebootarr/core";
import { LOCAL_ACTOR, actorOf } from "./auth.js";
import {
  movieLibraryOwnership,
  musicLibraryOwnership,
  tvLibraryOwnership,
} from "./wanted-ownership.js";
import {
  HttpError,
  dryRunOf,
  isRecord,
  listPageBounds,
  mediaTypeParam,
  objectBody,
  pageInfo,
  queryValue,
  readJson,
  requireApplyConfirmation,
  requireMediaType,
  requireMethod,
  requireText,
  send,
} from "./http.js";
import type { ResolvedSubjectUrl } from "./subject-url.js";
import { subjectPolicyOracle } from "./subject-policy.js";
import { wantedStatusMap } from "./wanted-status.js";
import {
  annotateWantedCandidates,
  defaultAcquisitionDeps,
  grabWantedCandidate,
  subjectIdsWithActiveGrabs,
  wantedAcquireTransports,
  type AcquisitionDeps,
} from "./acquisition.js";

/** Resolves a provider URL to a subject; the app composes it over the metadata map. */
export type SubjectUrlResolver = (text: string) => Promise<ResolvedSubjectUrl>;

export interface WantedDeps {
  readonly registry: WantedRegistry;
  readonly store: WantedStore;
  readonly actor?: string;
  readonly policyFor?: import("@freebootarr/core").SubjectPolicyOracle;
  /** Acquisition composition for a single-item acquire; defaults to the process wiring. */
  readonly acquisition?: AcquisitionDeps;
  /** Test seams for the single-item acquire route. */
  readonly acquireSearch?: (
    request: SearchRequest,
    options: { readonly signal?: AbortSignal },
  ) => Promise<WantedAcquireSearchResult>;
  readonly acquireGrab?: (input: WantedAcquireGrabInput) => Promise<WantedAcquireGrabResult>;
  readonly now?: () => string;
}

/**
 * Music's discovery sources are the deployed pipeline: ListenBrainz fresh
 * releases, Deezer album charts, and MusicBrainz searches when enabled. Movie
 * and TV keep the source-less domains until their providers land.
 *
 * The registry is built on first use, not at composition: the music
 * composition reads effective settings, and a corrupt database must surface as
 * a 500 on the route that reads it rather than as a crash at startup. It is
 * memoised so the tag and airplay caches survive between runs; changing a
 * construction-time source option (the lookback window, say) needs a restart,
 * while the taste is read by every run.
 */
function discoveryRegistry(): WantedRegistry {
  return new WantedRegistry()
    .register(createMusicDiscoveryDomain({ ownership: musicLibraryOwnership() }))
    .register(createMovieDomain({ ownership: movieLibraryOwnership() }))
    .register(createTvDomain({ ownership: tvLibraryOwnership() }));
}

let sharedStore: WantedStore | null = null;

/** The writer process owns one cached document, even when requests interleave with jobs. */
export function defaultWantedStore(): WantedStore {
  // Construct on first access: a corrupt file must surface at the caller
  // trying to read it, not while importing a module. The limits are read live
  // from effective settings so a settings write applies to the next admission.
  sharedStore ??= new WantedStore({
    limitsFor: (mediaType) => mediaWantedLimits(mediaType, effectiveSettings()),
  });
  return sharedStore;
}

/** Simulate a process restart in persistence tests. */
export function resetWantedStore(): void {
  sharedStore = null;
}

/** The default wiring: three domains, real music sources, the process store. */
export function defaultWantedDeps(): WantedDeps {
  let registry: WantedRegistry | null = null;
  return {
    get registry(): WantedRegistry {
      registry ??= discoveryRegistry();
      return registry;
    },
    get store(): WantedStore {
      return defaultWantedStore();
    },
    actor: LOCAL_ACTOR,
    policyFor: subjectPolicyOracle(),
  };
}

function countsFor(items: readonly { domainId: string; state: string }[]) {
  const byDomain = new Map<string, { total: number; byState: Record<string, number> }>();
  for (const item of items) {
    const entry = byDomain.get(item.domainId) ?? { total: 0, byState: {} };
    entry.total += 1;
    entry.byState[item.state] = (entry.byState[item.state] ?? 0) + 1;
    byDomain.set(item.domainId, entry);
  }
  return byDomain;
}

function domainSummaries(deps: WantedDeps, items: readonly { domainId: string; state: string }[]) {
  const counts = countsFor(items);
  const settings = effectiveSettings();
  return deps.registry.summaries().map((summary) => ({
    ...summary,
    enabled: mediaEnabled(summary.mediaType, settings),
    acquire: mediaAcquireEnabled(summary.mediaType, settings),
    quality: mediaQualityGate(summary.mediaType, settings),
    counts: counts.get(summary.id) ?? { total: 0, byState: {} },
    limits: deps.store.capacity(summary.mediaType),
  }));
}

function requireDomainEnabled(domain: { readonly id: string; readonly mediaType: string }): void {
  if (!isMediaType(domain.mediaType) || !mediaEnabled(domain.mediaType)) {
    throw new HttpError(
      403,
      `${domain.mediaType} is disabled; enable media.${String(domain.mediaType)}.enabled before starting new work for ${domain.id}`,
      { code: "media-disabled", mediaType: domain.mediaType },
    );
  }
}

function optionalReason(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  return value;
}

/**
 * A bulk request names explicit ids or the list route's filter — never both,
 * and never neither. The filter shape is deliberately the same fields
 * `GET /api/wanted` accepts, so "all matching" means what the page is showing.
 */
function bulkSelectionOf(body: Record<string, unknown>): WantedBulkSelection {
  const hasIds = body.ids !== undefined;
  const hasFilter = body.filter !== undefined;
  if (hasIds === hasFilter) {
    throw new HttpError(400, "send exactly one of ids or filter");
  }
  if (hasIds) {
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      throw new HttpError(400, "ids must be a non-empty array");
    }
    const ids = body.ids.map((entry, index) => {
      if (typeof entry !== "string" || entry.trim().length === 0) {
        throw new HttpError(400, `ids[${index}] must be a non-empty string`);
      }
      return entry;
    });
    return { ids };
  }
  const rawFilter = body.filter;
  if (!isRecord(rawFilter)) throw new HttpError(400, "filter must be an object");
  const allowed = new Set(["domainId", "mediaType", "state", "scope"]);
  for (const key of Object.keys(rawFilter)) {
    if (!allowed.has(key)) throw new HttpError(400, `filter.${key} is not a supported field`);
  }
  const filter: {
    domainId?: string;
    mediaType?: MediaType;
    state?: WantedState;
    scope?: WantedScope;
  } = {};
  if (rawFilter.domainId !== undefined) {
    if (typeof rawFilter.domainId !== "string" || rawFilter.domainId.trim().length === 0) {
      throw new HttpError(400, "filter.domainId must be a non-empty string");
    }
    filter.domainId = rawFilter.domainId.trim();
  }
  if (rawFilter.mediaType !== undefined) {
    filter.mediaType = requireMediaType(rawFilter.mediaType, "filter.mediaType");
  }
  if (rawFilter.state !== undefined) {
    if (!isWantedState(rawFilter.state)) {
      throw new HttpError(400, `filter.state must be one of ${WANTED_STATES.join(", ")}`);
    }
    filter.state = rawFilter.state;
  }
  if (rawFilter.scope !== undefined) {
    if (!isWantedScope(rawFilter.scope)) {
      throw new HttpError(400, `filter.scope must be one of ${WANTED_SCOPES.join(", ")}`);
    }
    filter.scope = rawFilter.scope;
  }
  return { filter };
}

function numberOption(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HttpError(400, `${field} must be a finite number`);
  }
  return value;
}

/**
 * The widest per-source limit a run may be asked for.
 *
 * The engine defaults `limitPerSource` to the `max_subjects` setting, and the
 * settings schema caps that setting at this number; a request naming more would
 * make the route able to ask for work the operator's own knob cannot express.
 * The engine itself still accepts a larger injected limit — this is the HTTP
 * edge's bound, not the engine's.
 */
function runLimitCeiling(): number {
  return SETTING_SPECS.max_subjects?.max ?? Number.MAX_SAFE_INTEGER;
}


export async function handleWanted(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: WantedDeps,
  resolveUrl?: SubjectUrlResolver,
  actor = actorOf(deps),
): Promise<boolean> {
  if (!path.startsWith("/api/wanted")) return false;

  if (path === "/api/wanted/domains") {
    if (!requireMethod(request, response, ["GET"])) return true;
    send(response, 200, {
      domains: domainSummaries(deps, deps.store.list()),
      states: WANTED_STATES,
      transitions: WANTED_TRANSITIONS,
      actor,
    });
    return true;
  }

  if (path === "/api/wanted/run") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));

    const domainId = requireText(body.domainId, "domainId");
    const domain = deps.registry.get(domainId);
    if (domain === undefined) throw new HttpError(404, `domain ${domainId} is not registered`);
    requireDomainEnabled(domain);

    let sources: string[] | undefined;
    if (body.sources !== undefined) {
      if (!Array.isArray(body.sources)) throw new HttpError(400, "sources must be an array");
      sources = body.sources.map((entry, index) => {
        const id = requireText(entry, `sources[${index}]`);
        if (!domain.sources.some((source) => source.id === id)) {
          const known = domain.sources.map((source) => source.id);
          throw new HttpError(
            400,
            `source ${id} is not configured for ${domainId} ` +
              `(configured: ${known.length === 0 ? "none" : known.join(", ")})`,
          );
        }
        return id;
      });
    }

    const limit = numberOption(body.limit, "limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new HttpError(400, "limit must be a positive integer");
    }
    const floor = numberOption(body.floor, "floor");
    if (floor !== undefined && floor < 0) {
      throw new HttpError(400, "floor must be greater than or equal to zero");
    }
    if (body.promote !== undefined && typeof body.promote !== "boolean") {
      throw new HttpError(400, "promote must be a boolean");
    }

    const report = await runDiscovery(deps.registry, domainId, {
      ...(sources === undefined ? {} : { sources }),
      // Clamped here because the route is the only place a request can name a
      // number larger than the setting that is supposed to bound a run.
      ...(limit === undefined ? {} : { limitPerSource: Math.min(limit, runLimitCeiling()) }),
      ...(floor === undefined ? {} : { floor }),
      ...(body.promote === undefined ? {} : { promote: body.promote }),
      ...(domainId === MUSIC_RELEASE_DOMAIN_ID
        ? { musicRecommendationLimit: effectiveSettings().discover.shelf_size }
        : {}),
      ...(deps.policyFor === undefined ? {} : { policyFor: deps.policyFor }),
      actor,
      store: deps.store,
    });
    send(response, 200, { report });
    return true;
  }

  if (path === "/api/wanted") {
    if (method === "GET") {
      const state = queryValue(url, "state");
      if (state !== undefined && !isWantedState(state)) {
        throw new HttpError(400, `state must be one of ${WANTED_STATES.join(", ")}`);
      }
      const scope = queryValue(url, "scope");
      if (scope !== undefined && !isWantedScope(scope)) {
        throw new HttpError(400, `scope must be one of ${WANTED_SCOPES.join(", ")}`);
      }
      const mediaType = mediaTypeParam(url);
      const bounds = listPageBounds(url);
      // The store pages its own list; copying the whole collection to slice
      // it was the one unbounded allocation left on this route.
      const result = deps.store.page(
        {
          domainId: queryValue(url, "domainId"),
          state,
          scope,
          mediaType,
          catalogKey: queryValue(url, "catalogKey"),
        },
        bounds.limit,
        bounds.offset,
      );
      const presentation = queryValue(url, "presentation") === "discover";
      const keys = presentation ? result.items.map(catalogKeyOfWanted) : [];
      const metadata = new Map(
        selectSubjectMetadataByKeys([...new Set(keys)]).map((entry) => [entry.catalogKey, entry]),
      );
      const statuses = await wantedStatusMap(result.items, {
        settings: effectiveSettings(),
        ...(deps.acquisition === undefined ? {} : { store: deps.acquisition.store }),
      });
      const withStatus = (item: (typeof result.items)[number]) => ({
        ...item,
        status: statuses.get(item.id) ?? null,
      });
      send(response, 200, {
        items: presentation ? result.items.map((item) => {
          const catalogKey = catalogKeyOfWanted(item);
          const title = metadata.get(catalogKey);
          return {
            ...withStatus(item),
            catalogKey,
            title: title?.name ?? null,
            hasPoster: title?.poster != null && title.poster.kind !== "none",
          };
        }) : result.items.map(withStatus),
        page: pageInfo(bounds, result.total, result.items.length),
      });
      return true;
    }

    if (method === "POST") {
      const body = objectBody(await readJson(request));
      const domainId = requireText(body.domainId, "domainId");
      const domain = deps.registry.get(domainId);
      if (domain === undefined) throw new HttpError(404, `domain ${domainId} is not registered`);
      requireDomainEnabled(domain);

      // A subject is named either by the id a source already produced, or by
      // the provider URL a person copied. Sending both ids is ambiguous: the
      // URL would have to win silently, and a caller that got the id wrong
      // would never see the correction. A name is different — with a URL it is
      // the operator's display override, not a second identity.
      const subjectUrl = body.subjectUrl === undefined || body.subjectUrl === null
        ? null
        : requireText(body.subjectUrl, "subjectUrl");
      if (subjectUrl !== null && body.subjectId !== undefined) {
        throw new HttpError(400, "send either subjectUrl or subjectId, not both");
      }

      let identity: { subjectId: string; subjectName: string };
      if (subjectUrl !== null) {
        if (resolveUrl === undefined) {
          throw new HttpError(503, "this server has no metadata provider to resolve subjectUrl");
        }
        const resolved = await resolveUrl(subjectUrl);
        if (resolved.kind !== domain.subjectKind) {
          throw new HttpError(
            422,
            `${domain.id} holds ${domain.subjectKind} subjects; the URL names a ${resolved.kind}` +
              (resolved.kind === "artist" ? " (artist links belong on the Taste page)" : ""),
          );
        }
        identity = {
          subjectId: resolved.subjectId,
          subjectName:
            body.subjectName === undefined
              ? resolved.subjectName
              : requireText(body.subjectName, "subjectName"),
        };
      } else {
        identity = {
          subjectId: requireText(body.subjectId, "subjectId"),
          subjectName: requireText(body.subjectName, "subjectName"),
        };
      }

      const rawQuality = body.quality === undefined || body.quality === null ? undefined : body.quality;
      if (rawQuality !== undefined && !isWantedQuality(rawQuality)) {
        throw new HttpError(400, `quality must be "${WANTED_QUALITY_BEST}" or omitted`);
      }
      const input = {
        domainId: domain.id,
        mediaType: domain.mediaType,
        subjectKind: domain.subjectKind,
        subjectId: identity.subjectId,
        subjectName: identity.subjectName,
        state: WANTED_STATE.wanted,
        reason: optionalReason(body.reason, "reason"),
        runId: null,
        ...(rawQuality === undefined ? {} : { quality: rawQuality }),
      };
      let result;
      try {
        result = deps.store.add(input, actor);
      } catch (error) {
        if (error instanceof WantedCapError) {
          throw new HttpError(409, error.message, {
            code: "wanted-cap",
            refusals: error.refusals,
          });
        }
        throw error;
      }
      send(response, result.created ? 201 : 200, { item: result.item, created: result.created });
      return true;
    }

    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  if (path === "/api/wanted/bulk") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    const action = requireText(body.action, "action");
    if (action !== WANTED_BULK_ACTION.state && action !== WANTED_BULK_ACTION.delete) {
      throw new HttpError(400, 'action must be "state" or "delete"');
    }
    const dryRun = dryRunOf(body);
    const selection = bulkSelectionOf(body);

    try {
      if (action === WANTED_BULK_ACTION.delete) {
        if (body.state !== undefined && body.state !== null) {
          throw new HttpError(400, "state cannot be used with delete");
        }
        const report = deps.store.bulkRemove(selection, actor, { dryRun });
        send(response, 200, { report });
        return true;
      }
      const state = requireText(body.state, "state");
      if (!isWantedState(state)) {
        throw new HttpError(400, `state must be one of ${WANTED_STATES.join(", ")}`);
      }
      const reason = optionalReason(body.reason, "reason");
      const report = deps.store.bulkSetState(selection, state, reason, actor, { dryRun });
      send(response, 200, { report });
    } catch (error) {
      if (error instanceof TypeError) throw new HttpError(400, error.message);
      throw error;
    }
    return true;
  }

  const grabPath = /^\/api\/wanted\/([^/]+)\/grab$/.exec(path);
  if (grabPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(grabPath[1] ?? "");
    const wanted = deps.store.get(id);
    if (wanted === null) throw new HttpError(404, `wanted item ${id} not found`);
    const parsed = await readJson(request);
    if (parsed !== undefined && !isRecord(parsed)) {
      throw new HttpError(400, "body must be an object", { field: "body" });
    }
    const body = parsed ?? {};
    const dryRun = dryRunOf(body);
    requireApplyConfirmation(body, dryRun, {
      message: "grab applies a send; send confirm: true with dryRun: false",
      code: "confirm-required",
    });
    if (!isRecord(body.candidate)) {
      throw new HttpError(400, "candidate must be an object", { field: "candidate" });
    }
    if (body.override !== undefined && typeof body.override !== "boolean") {
      throw new HttpError(400, "override must be a boolean", { field: "override" });
    }
    const settings = effectiveSettings();
    if (!mediaEnabled(wanted.mediaType, settings)) {
      throw new HttpError(
        403,
        `${wanted.mediaType} is disabled; enable media.${wanted.mediaType}.enabled before grabbing`,
        { code: "media-disabled", mediaType: wanted.mediaType },
      );
    }
    if (!acquisitionEnabled(wanted.mediaType, settings)) {
      throw new HttpError(
        403,
        `acquisition is off for ${wanted.mediaType}; only files already on disk are imported`,
        { code: "acquisition-disabled", mediaType: wanted.mediaType },
      );
    }
    const candidate = {
      indexerId: requireText(body.candidate.indexerId, "candidate.indexerId"),
      guid: requireText(body.candidate.guid, "candidate.guid"),
      title: requireText(body.candidate.title, "candidate.title"),
    };
    const acquisition = deps.acquisition ?? defaultAcquisitionDeps();
    const outcome = await grabWantedCandidate(acquisition, {
      wanted,
      candidate,
      override: body.override === true,
      dryRun,
      now: deps.now?.() ?? new Date().toISOString(),
      actor: actorOf(deps),
      settings,
      wantedStore: deps.store,
    });
    send(response, outcome.dryRun ? 200 : 201, outcome);
    return true;
  }

  const acquirePath = /^\/api\/wanted\/([^/]+)\/acquire$/.exec(path);
  if (acquirePath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(acquirePath[1] ?? "");
    const wanted = deps.store.get(id);
    if (wanted === null) throw new HttpError(404, `wanted item ${id} not found`);
    const parsed = await readJson(request);
    if (parsed !== undefined && !isRecord(parsed)) {
      throw new HttpError(400, "body must be an object", { field: "body" });
    }
    const body = parsed ?? {};
    const dryRun = dryRunOf(body);
    requireApplyConfirmation(body, dryRun, {
      message: "acquire applies a grab; send confirm: true with dryRun: false",
      code: "confirm-required",
    });
    const settings = effectiveSettings();
    const acquisition = deps.acquisition ?? defaultAcquisitionDeps();
    const transports = wantedAcquireTransports(acquisition, { settings });
    const activeSubjects = dryRun ? new Set<string>() : await subjectIdsWithActiveGrabs(acquisition);
    const report: WantedAcquireReport = await runWantedAcquire({
      store: deps.store,
      settings,
      now: deps.now?.() ?? new Date().toISOString(),
      dryRun,
      wantedIds: [id],
      force: true,
      actor: actorOf(deps),
      search:
        deps.acquireSearch ??
        ((searchRequest) => transports.search(searchRequest)),
      grab:
        deps.acquireGrab ??
        ((input) => transports.grab(input)),
      hasActiveGrab: (item) => activeSubjects.has(item.subjectId),
    });
    const annotated = dryRun
      ? {
          ...report,
          items: await Promise.all(
            report.items.map(async (item) => ({
              ...item,
              candidates: await annotateWantedCandidates(acquisition, item.candidates),
            })),
          ),
        }
      : report;
    send(response, 200, { report: annotated });
    return true;
  }

  const qualityPath = /^\/api\/wanted\/([^/]+)\/quality$/.exec(path);
  if (qualityPath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(qualityPath[1] ?? "");
    const body = objectBody(await readJson(request));
    const raw = body.quality;
    let quality: WantedQuality | null;
    if (raw === null || raw === undefined || raw === WANTED_QUALITY_DEFAULT) {
      quality = null;
    } else if (isWantedQuality(raw)) {
      quality = raw;
    } else {
      throw new HttpError(
        400,
        `quality must be "${WANTED_QUALITY_BEST}" or "${WANTED_QUALITY_DEFAULT}"`,
      );
    }
    const item = deps.store.setQuality(id, quality, actor);
    if (item === null) throw new HttpError(404, `wanted item ${id} not found`);
    send(response, 200, { item });
    return true;
  }

  const statePath = /^\/api\/wanted\/([^/]+)\/state$/.exec(path);
  if (statePath !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = decodeURIComponent(statePath[1] ?? "");
    const body = objectBody(await readJson(request));
    const state = requireText(body.state, "state");
    if (!isWantedState(state)) {
      throw new HttpError(400, `state must be one of ${WANTED_STATES.join(", ")}`);
    }

    try {
      const item = deps.store.setState(id, state, optionalReason(body.reason, "reason"), actor);
      if (item === null) throw new HttpError(404, `wanted item ${id} not found`);
      send(response, 200, { item });
    } catch (error) {
      if (error instanceof WantedCapError) {
        throw new HttpError(409, error.message, {
          code: "wanted-cap",
          refusals: error.refusals,
        });
      }
      if (error instanceof RangeError) throw new HttpError(400, error.message);
      if (error instanceof TypeError) throw new HttpError(400, error.message);
      throw error;
    }
    return true;
  }

  const itemPath = /^\/api\/wanted\/([^/]+)$/.exec(path);
  if (itemPath !== null) {
    if (!requireMethod(request, response, ["DELETE"])) return true;
    const id = decodeURIComponent(itemPath[1] ?? "");
    if (!deps.store.remove(id, actor)) {
      throw new HttpError(404, `wanted item ${id} not found`);
    }
    send(response, 200, { removed: true, id });
    return true;
  }

  return false;
}
