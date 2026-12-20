/**
 * Discover → New routes.
 *
 * The browse and search reads are TMDB lists annotated with local state; they
 * never write. Want and Dismiss are the two mutations: Want writes the metadata
 * cache, provider alias, subject policy and wanted items; Dismiss writes the
 * cache, alias and a `never` policy so the candidate disappears from shelves.
 * Local ownership is checked first so Want cannot create a duplicate for a
 * title the library already has, even when the library row carries another
 * provider's id.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  acquisitionEnabled,
  appendEvent,
  cardFromScreenTitle,
  catalogIdentityOf,
  checkDiscoverAvailability,
  catalogKeyOf,
  catalogKeyOfWanted,
  combineWantedStatuses,
  discoverAliasKey,
  discoverMetadataForTitle,
  discoverShelfInfo,
  discoverStateOf,
  discoverTitleFacts,
  DISCOVER_AVAILABILITY_OUTCOME,
  dismissPolicyFor,
  effectiveSettings,
  isActiveWantedState,
  isImdbTitleId,
  isMbid,
  isWantedQuality,
  isValidLanguageTag,
  isValidRegion,
  LANGUAGE_OPTIONS,
  languageName,
  latestMusicRecommendations,
  LIBRARY_POLICY_CHANGED_EVENT,
  libraryHasSubject,
  mapScreenSeasonsFromPayload,
  mapScreenTitle,
  mediaEnabled,
  MUSIC_RELEASE_DOMAIN_ID,
  planMovieWant,
  planTvWant,
  ProviderError,
  REGION_OPTIONS,
  regionName,
  ScreenDiscoverService,
  ScreenMetadataService,
  selectCatalogGroups,
  selectSubjectAliases,
  selectSubjectAliasesForMedia,
  selectSubjectMetadataByKey,
  selectSubjectPolicies,
  selectSubjectPolicy,
  TMDB_PROVIDER_ID,
  TmdbProvider,
  wantPolicyFor,
  wantedId,
  wantedReleaseIsFuture,
  writeSubjectAlias,
  writeSubjectMetadata,
  writeSubjectPolicy,
  type DiscoverBrowseResult,
  type DiscoverCard,
  type DiscoverProviderStatus,
  type DiscoverShelfPageResult,
  type DiscoverSearchResult,
  type DiscoverStateSnapshot,
  type WantedItem,
  type WantedItemInput,
  type WantedQuality,
  type LocaleOption,
  type OmdbRatings,
  type ScreenRating,
  type ScreenDiscoverMedia,
  type ScreenSeason,
  type ScreenTitle,
  type Settings,
  type TvWantMode,
  type WantedAcquireStatus,
  type WantedStore,
} from "@freebootarr/core";
import { wantedStatusMap } from "./wanted-status.js";
import {
  annotateWantedCandidates,
  defaultAcquisitionDeps,
  grabWantedCandidate,
  wantedAcquireTransports,
  type AcquisitionDeps,
} from "./acquisition.js";
import {
  HttpError,
  dryRunOf,
  isRecord,
  objectBody,
  queryValue,
  readJson,
  requireMethod,
  requireText,
  send,
} from "./http.js";
import { LOCAL_ACTOR } from "./auth.js";
import { callProvider } from "./provider-http.js";
import type { MetadataDeps } from "./metadata.js";

/** The settings pickers' vocabulary route; named once for the router and `/api`. */
export const DISCOVER_OPTIONS_PATH = "/api/discover/options";

export interface DiscoverDeps {
  /** The current TMDB provider, or null when no key/credential is configured. */
  readonly tmdb: () => TmdbProvider | null;
  /** Why TMDB is unavailable, phrased for the operator; never a credential. */
  readonly unavailableReason: () => string | null;
  readonly ratings?: () => Pick<OmdbRatings, "lookup"> | null;
  /** Lazy so creating the app does not open the wanted store before a route needs it. */
  readonly store: () => Pick<WantedStore, "list" | "addMany" | "get">;
  /** Test seam: an ISO timestamp clock. */
  readonly now?: () => string;
  /**
   * Acquisition composition for availability checks and forced fetches.
   * A getter when the app builds Discover before acquisition; the default is
   * the process wiring.
   */
  readonly acquisition?: AcquisitionDeps | (() => AcquisitionDeps);
}

function acquisitionFor(deps: DiscoverDeps): AcquisitionDeps {
  const value = deps.acquisition;
  return typeof value === "function" ? value() : value ?? defaultAcquisitionDeps();
}

export interface DiscoverDepsOptions {
  readonly metadata: MetadataDeps;
  readonly store: () => Pick<WantedStore, "list" | "addMany" | "get">;
  readonly now?: () => string;
}

export function discoverDepsFor(options: DiscoverDepsOptions): DiscoverDeps {
  const { metadata } = options;
  return {
    tmdb: () => {
      const provider = metadata.providers?.get(TMDB_PROVIDER_ID);
      return provider instanceof TmdbProvider ? provider : null;
    },
    unavailableReason: () => {
      const unavailable = metadata.unavailable?.find(
        (entry) => entry.providerId === TMDB_PROVIDER_ID,
      );
      return (
        unavailable?.reason ??
        "set `lookups.tmdb_api_key` in Setup → External lookups (or `FREEBOOTARR_TMDB_API_KEY`); TMDB answers 401 without a v3 key or a v4 read token"
      );
    },
    ratings: () => metadata.ratings ?? null,
    store: options.store,
    ...(options.now === undefined ? {} : { now: options.now }),
  };
}

function nowOf(deps: DiscoverDeps): string {
  return deps.now === undefined ? new Date().toISOString() : deps.now();
}

function mediaParam(raw: string | undefined, fallback?: ScreenDiscoverMedia): ScreenDiscoverMedia {
  if (raw === undefined || raw.trim() === "") {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, "media is required (movie or tv)");
  }
  if (raw === "movie" || raw === "tv") return raw;
  throw new HttpError(400, "media must be movie or tv");
}

function genreParam(url: URL): number | null {
  const raw = queryValue(url, "genre");
  if (raw === undefined || raw.trim() === "") return null;
  if (!/^[1-9]\d{0,8}$/.test(raw.trim())) {
    throw new HttpError(400, "genre must be a positive integer TMDB genre id");
  }
  return Number(raw.trim());
}

function tmdbIdFrom(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[1-9]\d{0,17}$/.test(value.trim())) return value.trim();
  throw new HttpError(400, "tmdbId must be a positive integer");
}

function tvWantModeFrom(value: unknown): TvWantMode {
  if (value === undefined || value === null) return effectiveSettings().discover.tv_want;
  if (value === "latest" || value === "all") return value;
  throw new HttpError(400, 'mode must be "latest" or "all"');
}

function providerStatus(deps: DiscoverDeps): DiscoverProviderStatus {
  const tmdb = deps.tmdb();
  if (tmdb === null) {
    return { available: false, reason: deps.unavailableReason() };
  }
  return { available: true, reason: null };
}

function requireProvider(deps: DiscoverDeps): TmdbProvider {
  const tmdb = deps.tmdb();
  if (tmdb === null) {
    throw new HttpError(
      503,
      `metadata provider ${TMDB_PROVIDER_ID} is not available: ${deps.unavailableReason() ?? "not configured"}`,
    );
  }
  return tmdb;
}

function requireMediaEnabled(media: ScreenDiscoverMedia): void {
  if (!mediaEnabled(media)) {
    throw new HttpError(
      403,
      `${media} is disabled; enable media.${media}.enabled before using Discover for ${media}`,
      { code: "media-disabled", mediaType: media },
    );
  }
}

/**
 * Local state checked against candidates: owned groups, active wanted items,
 * never policies and alias rows. The alias map is what joins a TMDB candidate
 * to a library title that was identified by TVDB or another provider.
 */
function stateSnapshot(deps: DiscoverDeps): DiscoverStateSnapshot {
  const ownedCatalogKeys = new Set<string>();
  for (const group of selectCatalogGroups()) {
    if (group.fileCount <= 0) continue;
    ownedCatalogKeys.add(catalogKeyOf(group.mediaType, group.subjectKind, group.subjectId));
  }
  const wantedCatalogKeys = new Set<string>();
  for (const item of deps.store().list()) {
    if (isActiveWantedState(item.state)) wantedCatalogKeys.add(catalogKeyOfWanted(item));
  }
  const dismissedCatalogKeys = new Set<string>();
  for (const policy of selectSubjectPolicies()) {
    if (policy.tracking === "never") dismissedCatalogKeys.add(policy.catalogKey);
  }
  const aliasCatalogKeys = new Map<string, string>();
  for (const alias of selectSubjectAliasesForMedia()) {
    aliasCatalogKeys.set(
      discoverAliasKey(alias.provider, alias.providerId, alias.kind),
      alias.catalogKey,
    );
  }
  return {
    ownedCatalogKeys,
    wantedCatalogKeys,
    dismissedCatalogKeys,
    aliasCatalogKeys,
  };
}

interface DiscoverCardWantedView {
  readonly phase: WantedAcquireStatus["phase"];
  readonly summary: string;
  readonly lastSearchedAt: string | null;
}

/**
 * The acquisition status of each wanted title on this page, keyed by catalog
 * key. A show's season entries share one key, so their statuses are combined
 * into the one badge the card has room for.
 */
async function wantedCardStatuses(
  deps: DiscoverDeps,
): Promise<Map<string, DiscoverCardWantedView>> {
  const items = deps.store().list().filter((item) => isActiveWantedState(item.state));
  if (items.length === 0) return new Map();
  const statuses = await wantedStatusMap(items, {
    settings: effectiveSettings(),
    ...(deps.now === undefined ? {} : { now: nowOf(deps) }),
  });
  const grouped = new Map<string, WantedAcquireStatus[]>();
  for (const item of items) {
    const status = statuses.get(item.id);
    if (status === undefined) continue;
    const key = catalogKeyOfWanted(item);
    const list = grouped.get(key);
    if (list === undefined) grouped.set(key, [status]);
    else list.push(status);
  }
  const out = new Map<string, DiscoverCardWantedView>();
  for (const [key, list] of grouped) {
    const combined = combineWantedStatuses(list);
    if (combined === null) continue;
    out.set(key, {
      phase: combined.phase,
      summary: combined.summary,
      lastSearchedAt: combined.lastSearchedAt,
    });
  }
  return out;
}

function withCardStatus<T extends { catalogKey: string; state: string }>(
  card: T,
  statuses: Map<string, DiscoverCardWantedView>,
): T & { wantedStatus?: DiscoverCardWantedView } {
  if (card.state !== "wanted") return card;
  const wantedStatus = statuses.get(card.catalogKey);
  return wantedStatus === undefined ? card : { ...card, wantedStatus };
}

interface CachedService {
  readonly ttl: number;
  readonly service: ScreenDiscoverService;
}

const services = new WeakMap<TmdbProvider, CachedService>();

function serviceFor(
  tmdb: TmdbProvider,
  ttl: number,
  deps: DiscoverDeps,
): ScreenDiscoverService {
  const existing = services.get(tmdb);
  if (existing !== undefined && existing.ttl === ttl) return existing.service;
  const service = new ScreenDiscoverService({
    tmdb,
    snapshotTtlMs: ttl,
    now: () => Date.parse(nowOf(deps)),
  });
  services.set(tmdb, { ttl, service });
  return service;
}

function emptyBrowse(
  media: ScreenDiscoverMedia,
  genre: number | null,
  status: DiscoverProviderStatus,
  settings: Settings,
  generatedAt: string,
): DiscoverBrowseResult & { provider: DiscoverProviderStatus } {
  return {
    media,
    shelves: [],
    genres: [],
    selectedGenre: genre,
    region: settings.discover.region,
    language: settings.discover.language,
    tvWantDefault: settings.discover.tv_want,
    generatedAt,
    provider: status,
  };
}

async function resolveCardDetails(
  tmdb: TmdbProvider,
  media: ScreenDiscoverMedia,
  tmdbId: string,
): Promise<{ card: DiscoverCard; title: ScreenTitle; seasons: ScreenSeason[] }> {
  const kind = media === "movie" ? "movie" : "series";
  const raw = await callProvider(() => tmdb.screenDetails(kind, tmdbId));
  const title = await callProvider(async () => mapScreenTitle(kind, raw));
  const card = cardFromScreenTitle(title);
  const seasons =
    media === "tv"
      ? await callProvider(async () => mapScreenSeasonsFromPayload(title.id, raw))
      : [];
  return { card, title, seasons };
}

async function handleDetails(response: ServerResponse, url: URL, deps: DiscoverDeps): Promise<void> {
  const key = queryValue(url, "catalogKey");
  if (key === undefined) throw new HttpError(400, "catalogKey is required");
  let identity: ReturnType<typeof catalogIdentityOf>;
  try {
    identity = catalogIdentityOf(key);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new HttpError(400, "catalogKey must identify a movie or TV series");
  }
  const kind = identity.mediaType === "tv" ? "series" : "movie";
  if (identity.mediaType === "music" || identity.subjectKind !== kind) {
    throw new HttpError(400, "catalogKey must identify a movie or TV series");
  }
  const aliases = selectSubjectAliases(key).filter((alias) => alias.kind === kind);
  const directTmdb = /^tmdb:([1-9]\d{0,17})$/.exec(identity.subjectId)?.[1];
  const tmdbAlias = aliases.find((alias) => alias.provider === "tmdb" && /^[1-9]\d{0,17}$/.test(alias.providerId));
  const localImdbId = [
    /^imdb:(tt\d+)$/.exec(identity.subjectId)?.[1],
    aliases.find((alias) => alias.provider === "imdb" && isImdbTitleId(alias.providerId))?.providerId,
  ].find(isImdbTitleId) ?? null;
  const tvdbId = /^tvdb:([1-9]\d{0,17})$/.exec(identity.subjectId)?.[1]
    ?? aliases.find((alias) => alias.provider === "tvdb" && /^[1-9]\d{0,17}$/.test(alias.providerId))?.providerId;
  let tmdbId = directTmdb ?? tmdbAlias?.providerId;
  if (tmdbId === undefined && localImdbId === null && tvdbId === undefined) {
    throw new HttpError(404, "This title has no linked movie or TV metadata");
  }
  const tmdb = requireProvider(deps);
  if (tmdbId === undefined) {
    const service = new ScreenMetadataService(tmdb);
    const external = localImdbId !== null
      ? await callProvider(() => service.findByExternalId("imdb", localImdbId))
      : tvdbId !== undefined ? await callProvider(() => service.findByExternalId("tvdb", tvdbId)) : null;
    if (external?.kind !== kind) throw new HttpError(404, "No matching title was found in TMDB");
    tmdbId = external.id;
  }
  const detailId = tmdbId;
  const details = await callProvider(async () => {
    const raw = await tmdb.screenDetails(kind, detailId, ["credits", "external_ids"]);
    const title = mapScreenTitle(kind, raw);
    return { title, ...discoverTitleFacts(title) };
  });
  const imdbId = details.imdbId ?? localImdbId;
  const ratings: ScreenRating[] = [];
  if (details.tmdbRating !== null) ratings.push({ source: "TMDB", value: details.tmdbRating, scale: 10 });
  let ratingsWarning: string | null = null;
  const omdb = deps.ratings?.();
  if (imdbId !== null && omdb != null) {
    try {
      ratings.push(...await omdb.lookup(imdbId));
    } catch (error) {
      if (!ProviderError.is(error)) throw error;
      ratingsWarning = error.message;
    }
  }
  const { title, year, overview, genres, runtimeMinutes } = details.title;
  send(response, 200, {
    catalogKey: key, title, year, overview, genres, runtimeMinutes, cast: details.cast, imdbId, ratings, ratingsWarning,
  });
}

interface ResolvedCardDetails {
  readonly card: DiscoverCard;
  readonly title: ScreenTitle;
  readonly seasons: readonly ScreenSeason[];
}

function qualityFrom(body: Record<string, unknown>): WantedQuality | undefined {
  const rawQuality = body.quality === undefined || body.quality === null ? undefined : body.quality;
  if (rawQuality !== undefined && !isWantedQuality(rawQuality)) {
    throw new HttpError(400, 'quality must be "best" or omitted', { field: "quality" });
  }
  return rawQuality;
}

interface AvailabilityPlan {
  readonly releaseDate: string | null;
  readonly subjects: readonly { readonly season: number | null; readonly input: WantedItemInput }[];
}

function availabilityPlan(
  media: ScreenDiscoverMedia,
  card: DiscoverCard,
  seasons: readonly ScreenSeason[],
  mode: TvWantMode,
  quality: WantedQuality | undefined,
  at: string,
): AvailabilityPlan {
  const releaseDate = card.date === "" ? null : card.date;
  if (media === "tv") {
    const plan = planTvWant(card, seasons, mode, at, quality);
    return {
      releaseDate,
      subjects: plan.wantedItems.map((input, index) => ({
        season: plan.seasonNumbers[index] ?? null,
        input,
      })),
    };
  }
  return { releaseDate, subjects: [{ season: null, input: planMovieWant(card, at, quality) }] };
}

interface AppliedWant {
  readonly card: DiscoverCard;
  readonly items: readonly WantedItem[];
  readonly body: Record<string, unknown>;
}

async function applyWantWithDetails(
  deps: DiscoverDeps,
  details: ResolvedCardDetails,
  options: {
    readonly media: ScreenDiscoverMedia;
    readonly tmdbId: string;
    readonly mode: TvWantMode | null;
    readonly quality: WantedQuality | undefined;
  },
  actor: string,
): Promise<AppliedWant> {
  const { card, title, seasons } = details;
  const { media, tmdbId, mode, quality } = options;
  const snapshot = stateSnapshot(deps);
  if (discoverStateOf(card, snapshot) === "owned") {
    throw new HttpError(409, `${card.title} is already in the library`, {
      code: "already-owned",
      catalogKey: card.catalogKey,
    });
  }

  const at = nowOf(deps);
  const existingMetadata = selectSubjectMetadataByKey(card.catalogKey);
  const existingPolicy = selectSubjectPolicy(card.catalogKey);
  const metadata = discoverMetadataForTitle(card, title, at, existingMetadata);
  const writtenMetadata = writeSubjectMetadata(metadata);
  writeSubjectAlias({
    catalogKey: card.catalogKey,
    provider: "tmdb",
    providerId: card.providerId,
    kind: card.subjectKind,
  });

  const wantPlan = media === "tv" ? planTvWant(card, seasons, mode ?? "latest", at, quality) : null;
  // Forward is a series verb; a film's want is "all", the non-TV state that
  // allows the library backfill to recreate the wanted item.
  const tracking = wantPlan?.tracking ?? "all";
  const policy = wantPolicyFor(card, tracking, at, actor, existingPolicy);
  const writtenPolicy = writeSubjectPolicy(policy);
  appendEvent({
    type: LIBRARY_POLICY_CHANGED_EVENT,
    actor,
    at,
    mediaType: writtenPolicy.mediaType,
    subjectKind: writtenPolicy.subjectKind,
    subjectId: writtenPolicy.subjectId,
    payload: { before: existingPolicy, after: writtenPolicy },
  });

  const inputs = wantPlan?.wantedItems ?? [planMovieWant(card, at, quality)];
  const added = deps.store().addMany(inputs, actor);
  appendEvent({
    type: "discover.want.applied",
    actor,
    at,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    payload: {
      media,
      tmdbId,
      catalogKey: card.catalogKey,
      mode,
      tracking,
      seasons: wantPlan?.seasonNumbers ?? [],
      created: added.created,
      createdIds: added.createdIds,
      refused: added.refused,
    },
  });

  return {
    card,
    items: added.items,
    body: {
      media,
      tmdbId,
      catalogKey: card.catalogKey,
      title: card.title,
      year: card.year,
      mode,
      tracking,
      seasons: wantPlan?.seasonNumbers ?? [],
      policy: writtenPolicy,
      before: existingPolicy,
      metadata: writtenMetadata,
      items: added.items,
      created: added.created,
      createdIds: added.createdIds,
      refused: added.refused,
    },
  };
}

async function handleWant(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
  actor: string,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);
  const mode = media === "tv" ? tvWantModeFrom(body.mode) : null;
  if (media === "movie" && body.mode !== undefined && body.mode !== null) {
    throw new HttpError(400, "mode only applies to tv");
  }
  const quality = qualityFrom(body);
  const details = await resolveCardDetails(tmdb, media, tmdbId);
  const applied = await applyWantWithDetails(deps, details, { media, tmdbId, mode, quality }, actor);
  send(response, 200, applied.body);
}

async function handleAvailability(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);
  const mode = media === "tv" ? tvWantModeFrom(body.mode) : null;
  if (media === "movie" && body.mode !== undefined && body.mode !== null) {
    throw new HttpError(400, "mode only applies to tv");
  }
  if (body.searchAnyway !== undefined && typeof body.searchAnyway !== "boolean") {
    throw new HttpError(400, "searchAnyway must be a boolean", { field: "searchAnyway" });
  }
  const quality = qualityFrom(body);
  const searchAnyway = body.searchAnyway === true;
  const details = await resolveCardDetails(tmdb, media, tmdbId);
  const settings = effectiveSettings();
  const at = nowOf(deps);
  const plan = availabilityPlan(
    media,
    details.card,
    details.seasons,
    mode ?? settings.discover.tv_want,
    quality,
    at,
  );
  const base = {
    media,
    tmdbId,
    catalogKey: details.card.catalogKey,
    title: details.card.title,
    releaseDate: plan.releaseDate,
    generatedAt: at,
  };
  const released = !wantedReleaseIsFuture(plan.releaseDate, at);
  const noAiredSeasons = media === "tv" && plan.subjects.length === 0;
  if (!released && (media === "movie" || noAiredSeasons) && !searchAnyway) {
    send(response, 200, {
      ...base,
      released: false,
      outcome: DISCOVER_AVAILABILITY_OUTCOME["not-released"],
      items: [],
      note: null,
    });
    return;
  }
  if (noAiredSeasons) {
    send(response, 200, {
      ...base,
      released,
      outcome: DISCOVER_AVAILABILITY_OUTCOME.none,
      items: [],
      note: "No aired seasons to search yet.",
    });
    return;
  }
  const acquisition = acquisitionFor(deps);
  const transports = wantedAcquireTransports(acquisition, { settings });
  if (transports.indexerCount === 0) {
    send(response, 200, {
      ...base,
      released,
      outcome: DISCOVER_AVAILABILITY_OUTCOME.none,
      items: [],
      note: "No configured sites can be searched.",
    });
    return;
  }
  const result = await checkDiscoverAvailability({
    items: plan.subjects,
    settings,
    now: at,
    runId: randomUUID(),
    search: (request) => transports.search(request),
  });
  const items = await Promise.all(
    result.items.map(async (item) => ({
      ...item,
      candidates: await annotateWantedCandidates(acquisition, item.candidates),
    })),
  );
  send(response, 200, { ...base, released, outcome: result.outcome, items, note: null });
}

async function handleFetch(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
  actor: string,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);
  const mode = media === "tv" ? tvWantModeFrom(body.mode) : null;
  if (media === "movie" && body.mode !== undefined && body.mode !== null) {
    throw new HttpError(400, "mode only applies to tv");
  }
  const quality = qualityFrom(body);
  const dryRun = dryRunOf(body);
  if (!dryRun && body.confirm !== true) {
    throw new HttpError(400, "fetch applies a send; send confirm: true with dryRun: false", {
      code: "confirm-required",
    });
  }
  if (!isRecord(body.candidate)) {
    throw new HttpError(400, "candidate must be an object", { field: "candidate" });
  }
  if (body.override !== undefined && typeof body.override !== "boolean") {
    throw new HttpError(400, "override must be a boolean", { field: "override" });
  }
  const candidate = {
    indexerId: requireText(body.candidate.indexerId, "candidate.indexerId"),
    guid: requireText(body.candidate.guid, "candidate.guid"),
    title: requireText(body.candidate.title, "candidate.title"),
  };
  const settings = effectiveSettings();
  if (!acquisitionEnabled(media, settings)) {
    throw new HttpError(
      403,
      `acquisition is off for ${media}; only files already on disk are imported`,
      { code: "acquisition-disabled", mediaType: media },
    );
  }
  const details = await resolveCardDetails(tmdb, media, tmdbId);
  const at = nowOf(deps);
  const plan = availabilityPlan(
    media,
    details.card,
    details.seasons,
    mode ?? settings.discover.tv_want,
    quality,
    at,
  );
  let input: WantedItemInput;
  if (media === "tv") {
    const seasonRaw = body.season;
    let season: number | null = null;
    if (seasonRaw !== undefined && seasonRaw !== null) {
      if (typeof seasonRaw !== "number" || !Number.isInteger(seasonRaw) || seasonRaw <= 0) {
        throw new HttpError(400, "season must be a positive integer", { field: "season" });
      }
      season = seasonRaw;
    }
    const subject =
      season === null
        ? plan.subjects.at(-1)
        : plan.subjects.find((entry) => entry.season === season);
    if (subject === undefined) {
      throw new HttpError(400, "season must be one of the aired seasons", { field: "season" });
    }
    input = subject.input;
  } else {
    const subject = plan.subjects[0];
    if (subject === undefined) throw new HttpError(400, "the title cannot be fetched");
    input = subject.input;
  }
  const acquisition = acquisitionFor(deps);
  const wantedStore = deps.store() as unknown as WantedStore;
  if (dryRun) {
    const transient: WantedItem = {
      id: wantedId(input.domainId, input.subjectId),
      domainId: input.domainId,
      mediaType: input.mediaType,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      subjectName: input.subjectName,
      state: "wanted",
      reason: input.reason ?? null,
      createdAt: input.at ?? at,
      updatedAt: input.at ?? at,
      runId: null,
      origin: "manual",
      ...(input.quality === undefined ? {} : { quality: input.quality }),
      ...(input.releaseDate === undefined || input.releaseDate === null
        ? {}
        : { releaseDate: input.releaseDate }),
    };
    const outcome = await grabWantedCandidate(acquisition, {
      wanted: transient,
      candidate,
      override: body.override === true,
      dryRun: true,
      now: at,
      actor,
      settings,
      wantedStore,
    });
    send(response, 200, outcome);
    return;
  }
  const applied = await applyWantWithDetails(deps, details, { media, tmdbId, mode, quality }, actor);
  const wanted =
    applied.items.find((item) => item.subjectId === input.subjectId) ??
    wantedStore.get(wantedId(input.domainId, input.subjectId));
  if (wanted === null) {
    throw new HttpError(500, "the wanted item could not be created for the fetch");
  }
  const outcome = await grabWantedCandidate(acquisition, {
    wanted,
    candidate,
    override: body.override === true,
    dryRun: false,
    now: at,
    actor,
    settings,
    wantedStore,
  });
  send(response, 201, { ...outcome, wantedId: wanted.id, catalogKey: details.card.catalogKey });
}

async function handleDismiss(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
  actor: string,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);

  const { card, title } = await resolveCardDetails(tmdb, media, tmdbId);
  const at = nowOf(deps);
  const existingMetadata = selectSubjectMetadataByKey(card.catalogKey);
  const existingPolicy = selectSubjectPolicy(card.catalogKey);
  const metadata = discoverMetadataForTitle(card, title, at, existingMetadata);
  writeSubjectMetadata(metadata);
  writeSubjectAlias({
    catalogKey: card.catalogKey,
    provider: "tmdb",
    providerId: card.providerId,
    kind: card.subjectKind,
  });
  const policy = dismissPolicyFor(card, at, actor, existingPolicy);
  const writtenPolicy = writeSubjectPolicy(policy);
  appendEvent({
    type: LIBRARY_POLICY_CHANGED_EVENT,
    actor,
    at,
    mediaType: writtenPolicy.mediaType,
    subjectKind: writtenPolicy.subjectKind,
    subjectId: writtenPolicy.subjectId,
    payload: { before: existingPolicy, after: writtenPolicy },
  });
  appendEvent({
    type: "discover.dismissed",
    actor,
    at,
    mediaType: card.mediaType,
    subjectKind: card.subjectKind,
    subjectId: card.subjectId,
    payload: { media, tmdbId, catalogKey: card.catalogKey },
  });

  send(response, 200, {
    media,
    tmdbId,
    catalogKey: card.catalogKey,
    title: card.title,
    dismissed: true,
    policy: writtenPolicy,
    before: existingPolicy,
  });
}

async function handleBrowse(
  response: ServerResponse,
  url: URL,
  deps: DiscoverDeps,
): Promise<void> {
  const media = mediaParam(queryValue(url, "media"), "movie");
  const genre = genreParam(url);
  const settings = effectiveSettings();
  const generatedAt = nowOf(deps);
  const baseStatus = providerStatus(deps);
  if (!mediaEnabled(media)) {
    const status: DiscoverProviderStatus = {
      available: false,
      reason: `${media} is disabled; enable media.${media}.enabled to browse ${media} discovery`,
    };
    send(response, 200, emptyBrowse(media, genre, status, settings, generatedAt));
    return;
  }
  if (!baseStatus.available) {
    send(response, 200, emptyBrowse(media, genre, baseStatus, settings, generatedAt));
    return;
  }
  const tmdb = requireProvider(deps);
  const service = serviceFor(tmdb, settings.discover.snapshot_ttl_ms, deps);
  const result = await service.browse({
    media,
    genre,
    region: settings.discover.region,
    language: settings.discover.language,
    shelfSize: settings.discover.shelf_size,
    newSeriesDays: settings.discover.new_series_days,
    tvWantDefault: settings.discover.tv_want,
    state: stateSnapshot(deps),
  });
  const statuses = await wantedCardStatuses(deps);
  send(response, 200, {
    ...result,
    shelves: result.shelves.map((shelf) => ({
      ...shelf,
      cards: shelf.cards.map((card) => withCardStatus(card, statuses)),
    })),
    generatedAt,
    provider: baseStatus,
  });
}

function pageParam(url: URL): number {
  const raw = queryValue(url, "page");
  if (raw === undefined || raw.trim() === "") return 1;
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,2}$/.test(trimmed) || Number(trimmed) > 500) {
    throw new HttpError(400, "page must be an integer between 1 and 500");
  }
  return Number(trimmed);
}

async function handleShelf(
  response: ServerResponse,
  url: URL,
  deps: DiscoverDeps,
): Promise<void> {
  const media = mediaParam(queryValue(url, "media"), "movie");
  const shelfId = (queryValue(url, "shelf") ?? "").trim();
  if (shelfId === "") throw new HttpError(400, "shelf is required");
  const info = discoverShelfInfo(media, shelfId);
  if (info === null) throw new HttpError(400, `${shelfId} is not a ${media} shelf`);
  const page = pageParam(url);
  const genre = genreParam(url);
  const settings = effectiveSettings();
  const generatedAt = nowOf(deps);
  const baseStatus = providerStatus(deps);
  const empty = (
    status: DiscoverProviderStatus,
  ): DiscoverShelfPageResult & { provider: DiscoverProviderStatus } => ({
    media,
    shelfId: info.id,
    label: info.label,
    description: info.description,
    cards: [],
    error: null,
    stale: false,
    page,
    totalPages: 1,
    hasMore: false,
    genres: [],
    selectedGenre: genre,
    region: settings.discover.region,
    language: settings.discover.language,
    generatedAt,
    provider: status,
  });
  if (!mediaEnabled(media)) {
    send(
      response,
      200,
      empty({
        available: false,
        reason: `${media} is disabled; enable media.${media}.enabled to browse ${media} discovery`,
      }),
    );
    return;
  }
  if (!baseStatus.available) {
    send(response, 200, empty(baseStatus));
    return;
  }
  const tmdb = requireProvider(deps);
  const service = serviceFor(tmdb, settings.discover.snapshot_ttl_ms, deps);
  const result = await service.shelfPage({
    media,
    shelf: shelfId,
    page,
    genre,
    region: settings.discover.region,
    language: settings.discover.language,
    shelfSize: settings.discover.shelf_size,
    newSeriesDays: settings.discover.new_series_days,
    state: stateSnapshot(deps),
  });
  const statuses = await wantedCardStatuses(deps);
  send(response, 200, {
    ...result,
    cards: result.cards.map((card) => withCardStatus(card, statuses)),
    generatedAt,
    provider: baseStatus,
  });
}

async function handleSearch(
  response: ServerResponse,
  url: URL,
  deps: DiscoverDeps,
): Promise<void> {
  const media = mediaParam(queryValue(url, "media"), "movie");
  const query = queryValue(url, "q");
  if (query === undefined || query.trim() === "") {
    throw new HttpError(400, "q is required");
  }
  const genre = genreParam(url);
  const page = pageParam(url);
  const settings = effectiveSettings();
  const generatedAt = nowOf(deps);
  const baseStatus = providerStatus(deps);
  if (!mediaEnabled(media)) {
    const status: DiscoverProviderStatus = {
      available: false,
      reason: `${media} is disabled; enable media.${media}.enabled to search ${media} discovery`,
    };
    send(response, 200, {
      media,
      query: query.trim(),
      selectedGenre: genre,
      cards: [],
      page,
      totalPages: 1,
      hasMore: false,
      generatedAt,
      provider: status,
    } satisfies DiscoverSearchResult & { provider: DiscoverProviderStatus });
    return;
  }
  if (!baseStatus.available) {
    send(response, 200, {
      media,
      query: query.trim(),
      selectedGenre: genre,
      cards: [],
      page,
      totalPages: 1,
      hasMore: false,
      generatedAt,
      provider: baseStatus,
    } satisfies DiscoverSearchResult & { provider: DiscoverProviderStatus });
    return;
  }
  const tmdb = requireProvider(deps);
  const service = serviceFor(tmdb, settings.discover.snapshot_ttl_ms, deps);
  const result = await service.search({
    media,
    query,
    genre,
    page,
    language: settings.discover.language,
    limit: settings.discover.shelf_size,
    state: stateSnapshot(deps),
  });
  const statuses = await wantedCardStatuses(deps);
  send(response, 200, {
    ...result,
    cards: result.cards.map((card) => withCardStatus(card, statuses)),
    generatedAt,
    provider: baseStatus,
  });
}

function sortLocaleOptions(options: readonly LocaleOption[]): LocaleOption[] {
  return [...options].sort(
    (left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code),
  );
}

function mergeRegionOptions(payload: unknown): readonly LocaleOption[] {
  if (!Array.isArray(payload)) return REGION_OPTIONS;
  const byCode = new Map(REGION_OPTIONS.map((option) => [option.code, option]));
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    const code = typeof entry.iso_3166_1 === "string" ? entry.iso_3166_1.trim() : "";
    if (!isValidRegion(code)) continue;
    const name =
      typeof entry.english_name === "string" && entry.english_name.trim().length > 0
        ? entry.english_name.trim()
        : regionName(code);
    byCode.set(code, { code, name });
  }
  return sortLocaleOptions([...byCode.values()]);
}

function mergeLanguageOptions(payload: unknown): readonly LocaleOption[] {
  if (!Array.isArray(payload)) return LANGUAGE_OPTIONS;
  const byCode = new Map(LANGUAGE_OPTIONS.map((option) => [option.code, option]));
  for (const entry of payload) {
    if (typeof entry !== "string" || !isValidLanguageTag(entry)) continue;
    byCode.set(entry, { code: entry, name: languageName(entry) });
  }
  return sortLocaleOptions([...byCode.values()]);
}

/**
 * The region and language pickers' vocabularies. The static union is always
 * available; a configured TMDB provider refreshes names and translation tags
 * through the provider's own cache, and an unavailable provider falls back
 * without turning the Settings page into an error.
 */
async function handleOptions(response: ServerResponse, deps: DiscoverDeps): Promise<void> {
  let regions: readonly LocaleOption[] = REGION_OPTIONS;
  let languages: readonly LocaleOption[] = LANGUAGE_OPTIONS;
  let source: "builtin" | "tmdb" = "builtin";
  const tmdb = deps.tmdb();
  if (tmdb !== null) {
    const [countries, translations] = await Promise.allSettled([
      tmdb.screenCountries(),
      tmdb.screenPrimaryTranslations(),
    ]);
    if (countries.status === "fulfilled") {
      regions = mergeRegionOptions(countries.value);
      source = "tmdb";
    }
    if (translations.status === "fulfilled") {
      languages = mergeLanguageOptions(translations.value);
      source = "tmdb";
    }
  }
  send(response, 200, { regions, languages, source });
}

function handleMusic(response: ServerResponse, deps: DiscoverDeps): void {
  if (!mediaEnabled("music")) {
    throw new HttpError(403, "Music discovery is disabled", { code: "media-disabled" });
  }
  const { decisions, ...run } = latestMusicRecommendations();
  const store = deps.store();
  const cards = decisions.flatMap((decision) => {
    const { subjectId, subjectKind, subjectName, score, components, reason } = decision;
    const catalogKey = catalogKeyOf("music", subjectKind, subjectId);
    if (
      store.get(wantedId(MUSIC_RELEASE_DOMAIN_ID, subjectId)) !== null ||
      libraryHasSubject({ mediaType: "music", subjectKind, subjectId }) ||
      selectSubjectPolicy(catalogKey)?.tracking === "never"
    ) return [];
    return [{
      subjectId,
      catalogKey,
      title: subjectName,
      score,
      explanation: reason,
      tasteMatch: (components?.relevance ?? 0) > 0,
      coverId: isMbid(subjectId) ? subjectId : null,
    }];
  });
  send(response, 200, { ...run, cards });
}

export async function handleDiscover(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: DiscoverDeps,
  actor = LOCAL_ACTOR,
): Promise<boolean> {
  if (!path.startsWith("/api/discover")) return false;

  if (path === DISCOVER_OPTIONS_PATH) {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleOptions(response, deps);
    return true;
  }

  if (path === "/api/discover") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleBrowse(response, url, deps);
    return true;
  }

  if (path === "/api/discover/shelf") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleShelf(response, url, deps);
    return true;
  }

  if (path === "/api/discover/search") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleSearch(response, url, deps);
    return true;
  }

  if (path === "/api/discover/availability") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleAvailability(response, deps, body);
    return true;
  }

  if (path === "/api/discover/fetch") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleFetch(response, deps, body, actor);
    return true;
  }

  if (path === "/api/discover/details") {
    if (!requireMethod(request, response, ["GET"])) return true;
    await handleDetails(response, url, deps);
    return true;
  }

  if (path === "/api/discover/music") {
    if (!requireMethod(request, response, ["GET"])) return true;
    handleMusic(response, deps);
    return true;
  }

  if (path === "/api/discover/want") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleWant(response, deps, body, actor);
    return true;
  }

  if (path === "/api/discover/dismiss") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request));
    await handleDismiss(response, deps, body, actor);
    return true;
  }

  throw new HttpError(404, "not found");
}
