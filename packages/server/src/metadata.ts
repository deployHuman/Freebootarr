/**
 * Metadata routes.
 *
 * The provider talks to a third party over the shared HTTP client and has its
 * own pacing, so this module never constructs one per request: a provider is a
 * dependency, built once by the process that owns the configuration. The default
 * dependency comes from `metadata-deps.ts`, which reads the operator's
 * configuration; a provider it cannot build is reported as `unavailable` with
 * the reason instead of vanishing, because a bare empty list reads as "no
 * providers exist" when the truth is "nobody set a contact address". Every route
 * for an absent provider answers 503 and repeats that reason.
 *
 * The provider id in the path is the plugin-facing identity, not a display name;
 * a second provider is a second id, never a second route.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { SUBJECT_KINDS } from "@freebootarr/core";
import type {
  FanartTvClient,
  MetadataProvider,
  OmdbRatings,
  ProviderCandidate,
  ProviderEntity,
  ProviderProbeResult,
  SubjectKind,
} from "@freebootarr/core";
import {
  HttpError,
  bodyRecordOrEmpty,
  integerParam,
  queryValue,
  readJson,
  requireText,
  send,
} from "./http.js";
import { callProvider } from "./provider-http.js";
import { metadataProviderSource, type UnavailableProvider } from "./metadata-deps.js";

const METADATA_LOOKUP_ROUTE_ACTION = {
  search: "search",
} as const;

export interface MetadataDeps {
  /** Configured providers by id. */
  readonly providers?: ReadonlyMap<string, MetadataProvider>;
  /**
   * Providers the configuration could name but not build, with the reason.
   * `undefined` means the caller did not supply a configuration at all; an
   * empty list means nothing is missing.
   */
  readonly unavailable?: readonly UnavailableProvider[];
  readonly ratings?: Pick<OmdbRatings, "lookup"> | null;
  readonly fanarttv?: FanartTvClient | null;
  readonly acoustid?: { probe(): Promise<ProviderProbeResult> } | null;
  /** Build a probe for a candidate key that has not been saved yet. */
  readonly probeKey?: (providerId: string, apiKey: string) => Promise<ProviderProbeResult>;
}

export function defaultMetadataDeps(): MetadataDeps {
  return metadataProviderSource();
}

function providerOrFail(deps: MetadataDeps, id: string): MetadataProvider {
  const provider = deps.providers?.get(id);
  if (provider === undefined) {
    const missing = deps.unavailable?.find((entry) => entry.providerId === id);
    const reason = missing === undefined ? "no provider is configured for it" : missing.reason;
    throw new HttpError(503, `metadata provider ${id} is not available: ${reason}`);
  }
  return provider;
}

function lookupUnavailable(deps: MetadataDeps, id: string, fallback: string): HttpError {
  const missing = deps.unavailable?.find((entry) => entry.providerId === id);
  return new HttpError(
    503,
    `metadata provider ${id} is not available: ${missing?.reason ?? fallback}`,
  );
}

/**
 * The route names core's whole vocabulary; whether a *provider* serves a kind
 * is the provider's own refusal (`ProviderError("unsupported")`), not this
 * list. A private copy of the list is how `work` became unreachable.
 */
function parseKind(raw: string): SubjectKind {
  const kind = SUBJECT_KINDS.find((candidate) => candidate === raw);
  if (kind === undefined) {
    throw new HttpError(400, `kind must be one of ${SUBJECT_KINDS.join(", ")}`);
  }
  return kind;
}

export async function handleMetadata(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: MetadataDeps = defaultMetadataDeps(),
): Promise<boolean> {
  const probeMatch = /^\/api\/metadata\/providers\/([^/]+)\/probe$/.exec(path);
  if (probeMatch !== null) {
    if (method !== "POST") throw new HttpError(405, "method not allowed", { allow: "POST" });
    const providerId = probeMatch[1] ?? "";
    const body = await readJson(request);
    const raw = bodyRecordOrEmpty(body);
    if (raw.key !== undefined && (typeof raw.key !== "string" || raw.key.trim() === "")) {
      throw new HttpError(400, "key must be a non-empty string");
    }
    const candidateKey = typeof raw.key === "string" ? raw.key.trim() : null;
    if (candidateKey !== null) {
      if (deps.probeKey === undefined) {
        throw new HttpError(400, `metadata provider ${providerId} cannot test an unsaved key`);
      }
      const result = await deps.probeKey(providerId, candidateKey);
      send(response, 200, {
        provider: providerId,
        ok: result.reason === null,
        status: result.status,
        reason: result.reason,
      });
      return true;
    }
    const provider = deps.providers?.get(providerId);
    let probe: (() => Promise<ProviderProbeResult>) | null = null;
    if (provider !== undefined) {
      // The probe is the provider's own cheapest authenticated call. A provider
      // without one is not a failure to hide; the caller says so by name.
      const providerProbe = (provider as { probe?: () => Promise<ProviderProbeResult> }).probe;
      if (typeof providerProbe === "function") probe = () => providerProbe.call(provider);
    } else if (providerId === "omdb") {
      if (deps.ratings === null || deps.ratings === undefined) {
        throw lookupUnavailable(deps, providerId, "OMDb API key is not configured");
      }
      const ratingsProbe = (deps.ratings as { probe?: () => Promise<ProviderProbeResult> }).probe;
      if (typeof ratingsProbe === "function") probe = () => ratingsProbe.call(deps.ratings);
    } else if (providerId === "fanarttv") {
      const fanarttv = deps.fanarttv;
      if (fanarttv === null || fanarttv === undefined) {
        throw lookupUnavailable(deps, providerId, "Fanart.tv API key is not configured");
      }
      probe = () => fanarttv.probe();
    } else if (providerId === "acoustid") {
      const acoustid = deps.acoustid;
      if (acoustid === null || acoustid === undefined) {
        throw lookupUnavailable(deps, providerId, "AcoustID application key is not configured");
      }
      probe = () => acoustid.probe();
    } else {
      providerOrFail(deps, providerId);
    }
    if (probe === null) {
      throw new HttpError(
        400,
        `metadata provider ${providerId} has no probe: it has no call that tests a credential alone`,
      );
    }
    const result = await probe();
    send(response, 200, {
      provider: providerId,
      ok: result.reason === null,
      // The provider's own status, never the key or the URL it travelled in.
      status: result.status,
      reason: result.reason,
    });
    return true;
  }

  const match = /^\/api\/metadata\/([^/]+)\/(search|entity|aliases)$/.exec(path);
  if (match === null) {
    if (path === "/api/metadata") {
      // The list is a read; the method is checked here rather than through
      // `requireMethod` so the handler keeps using the method its caller passes.
      if (method !== "GET") {
        response.setHeader("allow", "GET");
        send(response, 405, { error: { message: `method ${method} is not allowed here` } });
        return true;
      }
      send(response, 200, {
        providers: [...(deps.providers?.keys() ?? [])],
        // Additive and only included when the caller can answer: a caller that
        // supplies `{}` keeps the exact body it had, while the default resolver
        // always answers so the list never reads as "none exist".
        ...(deps.unavailable === undefined ? {} : { unavailable: deps.unavailable }),
      });
      return true;
    }
    return false;
  }
  if (method !== "GET") throw new HttpError(405, "method not allowed", { allow: "GET" });

  const [, providerId, action] = match;
  const provider = providerOrFail(deps, providerId ?? "");

  if (action === METADATA_LOOKUP_ROUTE_ACTION.search) {
    const kind = parseKind(requireText(queryValue(url, "kind"), "kind"));
    // The provider indexes an entity by title and, separately, by artist. One
    // `term` was tempting and wrong: "Björk Homogenic" as a title finds nothing,
    // while artist+title finds it. So the caller says which field it means.
    const title = queryValue(url, "title") ?? queryValue(url, "term");
    const artist = queryValue(url, "artist");
    if (title === undefined && artist === undefined) {
      throw new HttpError(400, "one of title, artist or term is required");
    }
    const limit = integerParam(url, "limit") ?? undefined;
    const candidates: readonly ProviderCandidate[] = await callProvider(() =>
      provider.search(kind, {
        ...(title === undefined ? {} : { title }),
        ...(artist === undefined ? {} : { artist }),
        ...(limit === undefined ? {} : { limit }),
      }),
    );
    send(response, 200, { provider: providerId, kind, title, artist, candidates });
    return true;
  }

  const providerEntityId = requireText(url.searchParams.get("id"), "id");

  if (action === "aliases") {
    const kind = parseKind(requireText(queryValue(url, "kind"), "kind"));
    const aliases = await callProvider(() => provider.aliases(kind, providerEntityId));
    send(response, 200, { provider: providerId, kind, id: providerEntityId, aliases });
    return true;
  }

  const kind = parseKind(requireText(queryValue(url, "kind"), "kind"));
  const includes = url.searchParams.getAll("include");
  const entity: ProviderEntity = await callProvider(() =>
    provider.lookup(
      { provider: provider.id, kind, providerId: providerEntityId },
      includes.length > 0 ? includes : undefined,
    ),
  );
  send(response, 200, entity);
  return true;
}
