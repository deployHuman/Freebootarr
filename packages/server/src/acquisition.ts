/**
 * The acquisition route: the one place a grab is asked for.
 *
 * A router module, in the style of `wanted.ts` and `downloads.ts`:
 * `handleAcquisition` returns true when it handled the request and false
 * otherwise, so the parent mounts it with one line.
 *
 * This is the composition the repository was missing. `GrabManager` existed in
 * `core/downloads` with tests and no caller, so every grab route was a read
 * model over a store nobody wrote. The manager is constructed here, from the
 * download clients the provider registry resolved, and it writes through
 * `deps.store` — which must be the same instance `downloads.ts` reads, or the
 * queue answers an honest empty list forever.
 *
 * A client that cannot be built is **skipped and named**, never fatal. One
 * misconfigured client must not make every grab a 500, for the same reason one
 * broken indexer must not fail every search: the route reports the skip with
 * its reason, and the operator fixes it. The discipline is `search-deps.ts`'s,
 * deliberately, so the two resolutions cannot drift.
 *
 * The link is never echoed. A Torznab URL carries the indexer's apikey and a
 * magnet can carry a tracker passkey; this API is read from a terminal whose
 * output is logged, so the response names the release and the client, never the
 * link, and the manager's own log lines carry neither.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  candidatePreview,
  evaluateCandidates,
  journalAttempt,
  manualApprovedDecision,
  manualTargetForRelease,
  wantedAcquireQueryOf,
  recordDecisions,
  isMediaType,
  messageOf,
  GrabManager,
  GrabManagerRuntime,
  GrabQuotaError,
  IndexerError,
  acquisitionEnabled,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  PendingSendError,
  ProviderService,
  searchTiers,
  appendEvent,
  checkGrabApproval,
  describeGrabEndReason,
  downloadCategoryFor,
  effectiveSettings,
  getDecision,
  mediaEnabled,
  infoHashFromMagnet,
  instantiateProvider,
  isDownloadedGrabState,
  isDownloadProtocol,
  normaliseTorrentHash,
  parseReleaseName,
  type DownloadClient,
  type DownloadPayload,
  type DownloadProtocol,
  type GrabRecord,
  type GrabStore,
  type Indexer,
  type MediaType,
  type Release,
  type Logger,
  type SearchCandidate,
  type SearchRequest,
  type Settings,
  type WantedAcquireCandidateGrab,
  type WantedAcquireCandidatePreview,
  type WantedAcquireGrabInput,
  type WantedAcquireGrabResult,
  type WantedAcquireSearchResult,
  type WantedItem,
  type ProviderView,
  type SiteSearch,
  type WantedStore,
} from "@freebootarr/core";
import { grabStore } from "./downloads.js";
import { searchIndexers, searchResultRef } from "./search-deps.js";
import {
  BODY_OBJECT_MESSAGE,
  HttpError,
  isRecord,
  objectBody,
  readJson,
  requireMethod,
  requireText,
  send,
} from "./http.js";

const GRAB_REFUSED_EVENT = "acquisition.grab_refused";

export interface AcquisitionDeps {
  /** The manager's store. The same instance the queue and history read. */
  readonly store: GrabStore;
  /** The provider registry: where the configured download clients live. */
  readonly service: ProviderService;
  readonly logger?: Logger;
  /** Injected so a test can pin a grab's timestamps; defaults to the wall clock. */
  readonly now?: () => number;
  /**
   * Test seam: the clients this route may use, resolved by the caller instead
   * of the registry. Absent in production, where `service` is the only source.
   */
  readonly clients?: readonly DownloadClient[];
  /**
   * Test seam: the indexers a candidate reference may resolve against.
   * Absent in production, where the registry is the only source.
   */
  readonly indexers?: readonly Indexer[];
  /**
   * The process search service. When present it is the one adapter-building
   * path; `indexers` stays for tests that want to pin the list.
   */
  readonly siteSearch?: SiteSearch;
}

export interface UnavailableClient {
  readonly providerId: string;
  readonly reason: string;
}

export interface AcquisitionClientView {
  readonly id: string;
  readonly name: string;
  readonly implementation: string;
  readonly available: boolean;
}

export interface ResolvedDownloadClients {
  readonly clients: readonly DownloadClient[];
  readonly unavailable: readonly UnavailableClient[];
}

interface ResolvedRow {
  readonly row: ProviderView;
  readonly client: DownloadClient;
}

interface ClientResolution {
  readonly resolved: readonly ResolvedRow[];
  readonly views: readonly AcquisitionClientView[];
  readonly unavailable: readonly UnavailableClient[];
}

function readRows(service: ProviderService, logger?: Logger): readonly ProviderView[] {
  try {
    return service.list({ kind: "download-client" });
  } catch (error) {
    // An unreadable registry is a real fault, but it is still not a reason to
    // fail every request: say so once and let the route answer honestly.
    logger?.error("the provider registry could not be read", {
      reason: messageOf(error),
    });
    return [];
  }
}

/**
 * Builds one row, or names why it cannot take a grab.
 *
 * A disabled row, a row the registry already marked unavailable, and an
 * adapter that throws are three different facts. They share one answer shape
 * because the caller only needs "can this client be used, and if not, why",
 * but the reason keeps them apart.
 */
function buildClient(
  service: ProviderService,
  row: ProviderView,
  logger?: Logger,
): { readonly client: DownloadClient } | { readonly reason: string } {
  if (!row.enabled) return { reason: "the client is disabled" };
  // `available` is the registry's verdict, computed when the row was written.
  // Reading it beats provoking the error and catching it: same answer, no
  // stack, and the reason is the one the provider page shows.
  if (!row.available) {
    return { reason: row.unavailableReason ?? "the implementation is not available" };
  }

  try {
    const resolved = service.store.withSecrets(row.id);
    if (resolved === null) return { reason: "the provider row disappeared" };
    const instantiated = instantiateProvider(
      resolved,
      logger === undefined ? {} : { logger },
    );
    if (instantiated.kind !== "download-client") {
      return { reason: "the row is not a download client" };
    }
    return { client: instantiated.client };
  } catch (error) {
    // Expected for a row whose settings no longer validate; the message names
    // the field, and the provider page already shows the row as configured.
    logger?.debug("a download client could not be instantiated", {
      providerId: row.id,
      reason: messageOf(error),
    });
    return { reason: messageOf(error) };
  }
}

function resolveClients(service: ProviderService, logger?: Logger): ClientResolution {
  const resolved: ResolvedRow[] = [];
  const views: AcquisitionClientView[] = [];
  const unavailable: UnavailableClient[] = [];

  for (const row of readRows(service, logger)) {
    const built = buildClient(service, row, logger);
    if ("client" in built) {
      resolved.push({ row, client: built.client });
      views.push({
        id: row.id,
        name: row.name,
        implementation: row.implementation,
        available: true,
      });
      continue;
    }

    views.push({
      id: row.id,
      name: row.name,
      implementation: row.implementation,
      available: false,
    });
    unavailable.push({ providerId: row.id, reason: built.reason });
  }

  return { resolved, views, unavailable };
}

/**
 * The adapters a grab may send to, plus why the rest were skipped.
 *
 * Built per request, not once at startup: a client added in the dashboard has
 * to be usable without a restart, and the cost is one indexed read plus object
 * construction, not a connection.
 */
export function downloadClients(
  service: ProviderService,
  logger?: Logger,
): ResolvedDownloadClients {
  const resolution = resolveClients(service, logger);
  return {
    clients: resolution.resolved.map((entry) => entry.client),
    unavailable: resolution.unavailable,
  };
}

export interface BuiltGrabManager {
  readonly manager: GrabManager;
  readonly clients: readonly DownloadClient[];
  readonly unavailable: readonly UnavailableClient[];
}

export interface BuildGrabManagerOptions {
  /**
   * The protocol a grab may send. Absent builds a poll-only manager: the
   * scheduled poll never sends, and asking it to would be a composition bug.
   */
  readonly protocol?: DownloadProtocol;
  /** Read per call, so a poller can move its clock between runs. */
  readonly now?: () => number;
  readonly logger?: Logger;
}

const grabRuntimes = new WeakMap<GrabStore, GrabManagerRuntime>();

/**
 * The one place a `GrabManager` is constructed.
 *
 * The grab route and the scheduled poll must run the same options — the same
 * store, client resolution, attempts bound and stall policy — or the state the
 * route records and the state the scheduler advances would be measured by two
 * different policies. `effectiveSettings()` is read here for the same reason:
 * `downloads.attempts`, `downloads.stall_hours` and `downloads.fail_hours`
 * have one home and one reader.
 *
 * `protocol` is supplied by a grab and omitted by a poll. A poll-only manager
 * has no release to ask for a protocol, so the guard turns a mistaken `grab()`
 * into an error instead of a send to a client of the wrong kind.
 */
export function buildGrabManager(
  deps: AcquisitionDeps,
  options: BuildGrabManagerOptions = {},
): BuiltGrabManager {
  const resolved =
    deps.clients === undefined
      ? downloadClients(deps.service, options.logger ?? deps.logger)
      : { clients: deps.clients, unavailable: [] };
  const settings = effectiveSettings();
  const now = options.now ?? deps.now;
  const logger = options.logger ?? deps.logger;
  let runtime = grabRuntimes.get(deps.store);
  if (runtime === undefined) {
    runtime = new GrabManagerRuntime();
    grabRuntimes.set(deps.store, runtime);
  }

  const manager = new GrabManager({
    clients: resolved.clients,
    store: deps.store,
    runtime,
    attemptsPerGrab: settings.downloads.attempts,
    stallPolicy: {
      stallAfterMs: settings.downloads.stall_hours * MS_PER_HOUR,
      failAfterMs: settings.downloads.fail_hours * MS_PER_HOUR,
    },
    protocolOf: (releaseId) => {
      if (options.protocol === undefined) {
        throw new Error(
          `this grab manager was built to poll; it cannot send release ${releaseId}`,
        );
      }
      return options.protocol;
    },
    ...(now === undefined ? {} : { now }),
    ...(logger === undefined ? {} : { logger }),
  });

  return { manager, clients: resolved.clients, unavailable: resolved.unavailable };
}

let processService: ProviderService | null = null;
let processDeps: AcquisitionDeps | null = null;

/**
 * The process-wide composition: the shared grab store and one registry.
 *
 * The service is memoised because a new `ProviderService` per request would
 * reopen the secret box and re-read the registry on every grab. The database
 * connection underneath it is the core's singleton, so this is not a second
 * writer — it is the same writer, reached through one object.
 */
export function defaultAcquisitionDeps(): AcquisitionDeps {
  processService ??= new ProviderService();
  processDeps ??= { store: grabStore(), service: processService };
  return processDeps;
}

interface GrabRequestBody {
  readonly releaseId: string;
  readonly title: string;
  readonly link: string;
  readonly protocol: DownloadProtocol;
  /** Resolved payload, when the server fetched one with the site's session. */
  readonly payload?: { bytes: Uint8Array; filename: string; contentType: string };
  readonly sizeBytes: number | null;
  readonly infoHash: string | null;
  readonly preferredClientId?: string;
  readonly decisionId?: number;
  /** The implied category of the decision's media type; absent for a manual grab. */
  readonly category?: string;
  /** True when no decision authorised it and the operator allows that. */
  readonly unapproved: boolean;
}

/**
 * Field by field, not a spread: `title` and `sizeBytes` are release facts the
 * decision owns, and the grab store has no column for them. They are validated
 * so a caller hears about a malformed release now, then deliberately dropped —
 * a grab is the send record keyed by `releaseId`.
 *
 * `decisionId` is the one release-adjacent fact that *is* stored: it names the
 * decision row that approved this send. It is checked here rather than at the
 * store because the answer a caller needs is "there is no such decision" or
 * "that decision is an import", both of which the record cannot know.
 */
function grabRequestOf(
  body: Record<string, unknown>,
  requireApproval: boolean,
  resolved: ResolvedCandidate | null,
): GrabRequestBody {
  const release = resolved === null ? body.release : {
    id: searchResultRef(resolved.indexerId, resolved.release.guid),
    title: resolved.release.title,
    link: resolved.release.downloadUrl,
    protocol: resolved.release.protocol,
    sizeBytes: resolved.release.sizeBytes,
  };
  if (!isRecord(release)) {
    throw new HttpError(400, "release must be an object", { field: "release" });
  }

  const releaseId = requireText(release.id, "release.id");
  const title = requireText(release.title, "release.title");
  const link = requireText(release.link, "release.link");

  const protocol = release.protocol;
  if (!isDownloadProtocol(protocol)) {
    throw new HttpError(400, "release.protocol must be torrent or usenet", {
      field: "release.protocol",
    });
  }

  if (release.sizeBytes !== undefined && release.sizeBytes !== null) {
    const size = release.sizeBytes;
    if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
      throw new HttpError(400, "release.sizeBytes must be a non-negative number", {
        field: "release.sizeBytes",
      });
    }
  }

  let preferredClientId: string | undefined;
  if (body.clientId !== undefined && body.clientId !== null) {
    preferredClientId = requireText(body.clientId, "clientId");
  }

  let decisionId: number | undefined;
  let decision = null;
  if (body.decisionId !== undefined && body.decisionId !== null) {
    const value = body.decisionId;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      throw new HttpError(400, "decisionId must be a positive integer", {
        field: "decisionId",
      });
    }
    decision = getDecision(value);
    if (decision === null) {
      throw new HttpError(400, `no decision has id ${String(value)}`, {
        field: "decisionId",
        decisionId: value,
      });
    }
    if (decision.action !== "grab") {
      throw new HttpError(
        400,
        `decision ${String(value)} has action ${decision.action}, not grab`,
        { field: "decisionId", decisionId: value, action: decision.action },
      );
    }
    // The type switch is the wider off: a disabled type starts no new work,
    // including a grab whose approved decision predates the switch.
    if (!mediaEnabled(decision.mediaType)) {
      throw new HttpError(
        403,
        `${decision.mediaType} is disabled; enable media.${decision.mediaType}.enabled before grabbing`,
        { code: "media-disabled", mediaType: decision.mediaType },
      );
    }
    // A library-only type is migrated, not acquired. The decision already
    // exists — it records what the engine would have done — and the grab is the
    // moment that becomes a download, so this is where the switch is enforced.
    if (!acquisitionEnabled(decision.mediaType)) {
      throw new HttpError(
        403,
        `acquisition is off for ${decision.mediaType}; only files already on disk are imported`,
        { code: "acquisition-disabled", mediaType: decision.mediaType },
      );
    }
    decisionId = value;
  }

  const sizeBytes =
    typeof release.sizeBytes === "number" && Number.isFinite(release.sizeBytes)
      ? release.sizeBytes
      : null;
  // A magnet names its own identity. For an HTTP link, only the adapter that
  // resolved this candidate can attest a hash; the request body cannot.
  const infoHash = protocol === "torrent"
    ? infoHashFromMagnet(link) ?? normaliseTorrentHash(resolved?.release.infoHash)
    : null;

  // The approval check is core's, so the CLI, the route and any future caller
  // answer the same question with the same rule. A refusal is recorded before
  // it is thrown: rule 3, rejections are first-class.
  const verdict = checkGrabApproval(
    decision,
    {
      releaseId,
      sizeBytes,
      infoHash,
      ...(resolved === null ? {} : {
        source: {
          indexerId: resolved.indexerId,
          guid: resolved.release.guid,
          reference: releaseId,
        },
      }),
    },
    { requireApproval },
  );
  if (!verdict.ok) {
    appendEvent({
      type: GRAB_REFUSED_EVENT,
      actor: "core:acquisition",
      subjectKind: "release",
      subjectId: releaseId,
      payload: {
        releaseId,
        code: verdict.code,
        reason: verdict.message,
        decisionId: verdict.decisionId,
        sizeBytes,
        infoHash,
      },
    });
    // "Approval required" is a policy refusal (403); the rest are the request
    // contradicting the record (422). A caller can tell "turn the switch on"
    // from "that release is not what was approved".
    const status = verdict.code === "approval-required" ? 403 : 422;
    throw new HttpError(status, verdict.message ?? "grab refused", {
      code: verdict.code,
      decisionId: verdict.decisionId,
    });
  }

  // The category is implied by the decision's media type, so a decided grab
  // keeps the download root ordered without the operator configuring it. A
  // manual grab names no decision, so its media type is unknown and the
  // provider's own default category remains the fallback.
  const category = decision === null ? undefined : downloadCategoryFor(decision.mediaType);
  return {
    releaseId,
    title,
    link,
    protocol,
    sizeBytes,
    infoHash,
    ...(preferredClientId === undefined ? {} : { preferredClientId }),
    ...(decisionId === undefined ? {} : { decisionId }),
    ...(category === undefined ? {} : { category }),
    unapproved: verdict.unapproved,
  };
}

/**
 * The candidate reference the dashboard posts instead of a link.
 *
 * A tracker's download URL carries the user's passkey, so it must not travel to
 * a browser. The row names what the person clicked (indexer, opaque reference,
 * title), the server asks that indexer again and takes the link from its answer.
 * The re-search is the price of never shipping a credential to the page, and it
 * is one request to one indexer.
 */
export interface CandidateGrabRef {
  readonly indexerId: string;
  readonly guid: string;
  readonly title: string;
}

function candidateRefOf(body: Record<string, unknown>): CandidateGrabRef | null {
  const candidate = body.candidate;
  if (candidate === undefined || candidate === null) return null;
  if (!isRecord(candidate)) throw new HttpError(400, "candidate must be an object", { field: "candidate" });
  return {
    indexerId: requireText(candidate.indexerId, "candidate.indexerId"),
    guid: requireText(candidate.guid, "candidate.guid"),
    title: requireText(candidate.title, "candidate.title"),
  };
}

export interface ResolvedCandidate {
  readonly indexerId: string;
  readonly release: Release;
  readonly indexer: Indexer;
}

/**
 * Find the release the reference names, through the indexer that offered it.
 *
 * A guid the indexer no longer returns is a `gone` answer, not a 500: the
 * tracker may have deleted it since the search, and "search again" is the
 * honest instruction. The title is the query because a guid alone is not a
 * search key on any protocol.
 */
async function searchCandidateReleases(
  indexer: Indexer,
  query: string,
): Promise<readonly Release[]> {
  try {
    return await indexer.search({ kind: "text", query, limit: 50 });
  } catch (error) {
    throw new HttpError(502, `indexer ${indexer.id} could not answer`, {
      indexerId: indexer.id,
      kind: IndexerError.is(error) ? error.kind : null,
    });
  }
}

function findCandidate(
  indexerId: string,
  releases: readonly Release[],
  guid: string,
): Release | undefined {
  return (
    releases.find((candidate) => searchResultRef(indexerId, candidate.guid) === guid)
    // Older callers may still supply a provider GUID. It stays a private input.
    ?? releases.find((candidate) => candidate.guid === guid)
  );
}

export async function resolveGrabCandidate(
  deps: AcquisitionDeps,
  ref: CandidateGrabRef,
): Promise<ResolvedCandidate> {
  const source =
    deps.indexers !== undefined
      ? { indexers: deps.indexers, unavailable: [] }
      : deps.siteSearch !== undefined
        ? deps.siteSearch.source({ only: ref.indexerId })
        : searchIndexers(deps.service, deps.logger, { only: ref.indexerId });

  const indexer = source.indexers.find((candidate) => candidate.id === ref.indexerId);
  if (indexer === undefined) {
    const reason = source.unavailable.find((entry) => entry.providerId === ref.indexerId)?.reason;
    throw new HttpError(
      409,
      `indexer ${ref.indexerId} cannot be asked: ${reason ?? "no such enabled indexer"}`,
      { indexerId: ref.indexerId, reason: reason ?? null },
    );
  }

  let releases = await searchCandidateReleases(indexer, ref.title);
  let release = findCandidate(indexer.id, releases, ref.guid);
  if (release === undefined) {
    // A scene title's group, year and quality tokens are not always what the
    // tracker indexes. The parser's title is a second, narrower query; the
    // first answer is kept when it already matched.
    const parsed = parseReleaseName(ref.title);
    const title = parsed.ok ? parsed.release.title.trim() : "";
    if (title.length > 0 && title !== ref.title) {
      releases = await searchCandidateReleases(indexer, title);
      release = findCandidate(indexer.id, releases, ref.guid);
    }
  }
  if (release === undefined) {
    throw new HttpError(
      404,
      `indexer ${ref.indexerId} no longer returns that release; search again`,
      { indexerId: ref.indexerId },
    );
  }
  return { indexerId: indexer.id, release, indexer };
}

/**
 * Fetch a candidate's payload with the indexer's own session.
 *
 * A definition-backed private site cannot hand its download URL to a client:
 * the URL is only valid with the login cookie, and the client does not have it.
 * The server resolves the link and sends the bytes. `unsupported` means the
 * adapter deliberately has no indirection (a public definition or a version-1
 * site), so the URL handoff stays. Any other failure is a real grab failure and
 * must not be reported as a sent job.
 */
async function resolvePayload(
  resolved: ResolvedCandidate | null,
): Promise<{ bytes: Uint8Array; filename: string; contentType: string } | null> {
  if (resolved === null) return null;
  let payload: DownloadPayload;
  try {
    payload = await resolved.indexer.resolve(resolved.release.downloadUrl);
  } catch (error) {
    if (IndexerError.is(error) && error.kind === "unsupported") return null;
    throw new HttpError(502, `indexer ${resolved.indexerId} could not resolve the release`, {
      indexerId: resolved.indexerId,
      kind: IndexerError.is(error) ? error.kind : null,
    });
  }
  if (payload.kind === "magnet") return null;
  return {
    bytes: payload.bytes,
    filename: `${resolved.release.title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120)}.${
      payload.kind === "nzb" ? "nzb" : "torrent"
    }`,
    contentType: payload.kind === "nzb" ? "application/x-nzb" : "application/x-bittorrent",
  };
}

function describedGrabEnd(grab: GrabRecord): {
  endReason: string | null;
  endReasonLabel: string | null;
  endReasonHint: string | null;
} {
  const described = describeGrabEndReason(grab.endReason);
  return {
    endReason: grab.endReason,
    endReasonLabel: described?.label ?? null,
    endReasonHint: described?.hint ?? null,
  };
}

function grabView(grab: GrabRecord): Record<string, unknown> {
  return {
    id: grab.id,
    releaseId: grab.releaseId,
    title: grab.title ?? null,
    state: grab.state,
    attempts: grab.attempts,
    clientId: grab.clientId.length === 0 ? null : grab.clientId,
    clientItemId: grab.clientItemId,
    intentId: grab.intentId.length === 0 ? null : grab.intentId,
    decisionId: grab.decisionId,
    createdAt: new Date(grab.createdAt).toISOString(),
    lastSeenAt: new Date(grab.lastSeenAt).toISOString(),
    ...describedGrabEnd(grab),
  };
}

/**
 * Execute one grab after the approval guard. Both the HTTP route and the
 * scheduled wanted-acquire job call this so quota, payload resolution, client
 * choice and the unapproved event cannot drift between entry points.
 */
export async function performGrabRequest(
  deps: AcquisitionDeps,
  body: Record<string, unknown>,
  resolved: ResolvedCandidate | null,
  limits = effectiveSettings().acquisition,
): Promise<GrabRecord> {
  const release = grabRequestOf(body, limits.require_approval, resolved);
  const payload = await resolvePayload(resolved);
  const requestBody = payload === null ? release : { ...release, payload };

  const built = buildGrabManager(deps, { protocol: release.protocol });
  assertDeliverable(built, release.protocol, release.preferredClientId);

  const grab = await built.manager.grab({
    releaseId: requestBody.releaseId,
    link: requestBody.link,
    title: requestBody.title,
    ...(requestBody.payload === undefined ? {} : { payload: requestBody.payload }),
    ...(requestBody.preferredClientId === undefined
      ? {}
      : { preferredClientId: requestBody.preferredClientId }),
    ...(requestBody.decisionId === undefined ? {} : { decisionId: requestBody.decisionId }),
    ...(requestBody.category === undefined ? {} : { category: requestBody.category }),
    ...(limits.grab_limit > 0 ? { quota: {
      maxGrabs: limits.grab_limit,
      windowMs: limits.grab_window_minutes * MS_PER_MINUTE,
    } } : {}),
  });

  if (release.unapproved) {
    appendEvent({
      type: "acquisition.grab_unapproved",
      actor: "core:acquisition",
      subjectKind: "release",
      subjectId: release.releaseId,
      payload: {
        grabId: grab.id,
        releaseId: release.releaseId,
        clientId: grab.clientId,
        note: "no approved decision; the importer will refuse a library row until one exists",
      },
    });
  }
  return grab;
}

/** The ledger refusals a person may not override: re-grabbing a known release buys nothing. */
const MANUAL_OVERRIDE_BLOCKED_GATES: ReadonlySet<string> = new Set([
  "already_imported",
  "blocklisted",
]);

function searchCandidateOf(indexer: Indexer, release: Release): SearchCandidate {
  const id = `${indexer.id}:${release.guid}`;
  return {
    id,
    key: { tier: "guid", value: id },
    release,
    origin: { indexerId: indexer.id, release },
    sources: [
      {
        indexerId: indexer.id,
        indexerName: indexer.name,
        guid: release.guid,
        seeders: release.seeders,
        sizeBytes: release.sizeBytes,
        publishedAt: release.publishedAt,
      },
    ],
    indexerCount: 1,
  };
}

export interface WantedCandidateGrabInput {
  readonly wanted: WantedItem;
  readonly candidate: CandidateGrabRef;
  /** Grab even when the evaluation rejects the candidate (quality, year, …). */
  readonly override: boolean;
  readonly dryRun: boolean;
  readonly now: string;
  readonly actor: string;
  readonly settings: Settings;
  readonly wantedStore: WantedStore;
}

export interface WantedCandidateGrabPreview {
  readonly title: string;
  readonly qualityLabel: string;
  readonly approved: boolean;
  readonly overrideRequired: boolean;
  readonly gate: string | null;
  readonly reason: string | null;
  readonly grabbed: WantedAcquireCandidateGrab | null;
  readonly inClient: boolean;
}

async function liveGrabsByRelease(
  deps: AcquisitionDeps,
): Promise<Map<string, WantedAcquireCandidateGrab>> {
  let grabs: readonly GrabRecord[];
  try {
    grabs = await deps.store.listGrabs();
  } catch (error) {
    deps.logger?.debug("the grab store could not be read for candidate availability", {
      reason: messageOf(error),
    });
    return new Map();
  }
  const newest = new Map<string, { grab: GrabRecord; createdAt: number }>();
  for (const grab of grabs) {
    // `cleaned` is imported and removed from the client, so re-grabbing it
    // would only duplicate a title.
    if (!isDownloadedGrabState(grab.state)) continue;
    const previous = newest.get(grab.releaseId);
    if (previous === undefined || grab.createdAt >= previous.createdAt) {
      newest.set(grab.releaseId, { grab, createdAt: grab.createdAt });
    }
  }
  return new Map(
    [...newest.entries()].map(([releaseId, { grab }]) => [
      releaseId,
      {
        grabId: grab.id,
        state: grab.state,
        clientId: grab.clientId.length === 0 ? null : grab.clientId,
        clientItemId: grab.clientItemId,
      },
    ]),
  );
}

/**
 * The info hashes the configured download clients already hold.
 *
 * A person may have added a torrent to the client directly; matching by hash
 * recognises that work instead of offering a duplicate grab. Failures are
 * ignored because a client that is down must not hide the rest of the list.
 */
async function clientTorrentHashes(deps: AcquisitionDeps): Promise<ReadonlySet<string>> {
  const clients =
    deps.clients === undefined
      ? downloadClients(deps.service, deps.logger).clients
      : deps.clients;
  const hashes = new Set<string>();
  for (const client of clients) {
    try {
      for (const item of await client.list()) {
        const hash = normaliseTorrentHash(item.id);
        if (hash !== null) hashes.add(hash);
      }
    } catch (error) {
      deps.logger?.debug("download client could not be listed for candidate availability", {
        clientId: client.id,
        reason: messageOf(error),
      });
    }
  }
  return hashes;
}

/**
 * Mark candidates that are already grabbed or already present in a download
 * client. Used by both the dry-run preview and the single-candidate grab.
 */
export async function annotateWantedCandidates(
  deps: AcquisitionDeps,
  candidates: readonly WantedAcquireCandidatePreview[],
): Promise<WantedAcquireCandidatePreview[]> {
  if (candidates.length === 0) return [];
  const [grabs, hashes] = await Promise.all([
    liveGrabsByRelease(deps),
    clientTorrentHashes(deps),
  ]);
  return candidates.map((candidate) => {
    const grabbed = grabs.get(searchResultRef(candidate.indexerId, candidate.guid)) ?? null;
    const grabbedHash = grabbed?.clientItemId == null ? null : normaliseTorrentHash(grabbed.clientItemId);
    return {
      ...candidate,
      grabbed,
      inClient:
        (candidate.infoHash !== null && hashes.has(candidate.infoHash)) ||
        (grabbedHash !== null && hashes.has(grabbedHash)),
    };
  });
}

export interface WantedCandidateGrabOutcome {
  readonly dryRun: boolean;
  readonly decisionId: number | null;
  readonly overrideUsed: boolean;
  readonly preview: WantedCandidateGrabPreview;
  readonly grab: {
    readonly id: string;
    readonly state: string;
    readonly clientId: string | null;
    readonly clientItemId: string | null;
    readonly endReason: string | null;
    readonly decisionId: number;
  } | null;
}

/**
 * Search a chosen result for one wanted item and grab it through the guarded
 * path, writing the approval decision the importer needs.
 *
 * The same evaluation the automatic pass uses decides whether the candidate
 * qualifies. A rejection is a refusal unless the caller asked to override it;
 * an override is recorded as an approved decision with its reason, so the
 * download imports and the audit trail says why the gate was bypassed. Ledger
 * refusals (already imported, blocklisted) cannot be overridden.
 */
export async function grabWantedCandidate(
  deps: AcquisitionDeps,
  input: WantedCandidateGrabInput,
): Promise<WantedCandidateGrabOutcome> {
  const resolved = await resolveGrabCandidate(deps, input.candidate);
  const query = wantedAcquireQueryOf(input.wanted);
  if (query === null) {
    throw new HttpError(
      400,
      `the wanted subject name cannot be turned into a ${input.wanted.mediaType} query`,
      { wantedId: input.wanted.id },
    );
  }
  const runId = randomUUID();
  const evaluation = evaluateCandidates(
    input.wanted,
    query,
    [searchCandidateOf(resolved.indexer, resolved.release)],
    input.settings,
    input.now,
    runId,
  );
  const evaluated = evaluation.candidates[0];
  if (evaluated === undefined) {
    throw new HttpError(500, "the candidate could not be evaluated");
  }
  const approvedByRules = evaluated.validation.outcome === "approved";
  const overrideRequired = !approvedByRules;
  const gate = evaluated.validation.gate;
  const reason =
    evaluated.validation.reasons[0]?.message ??
    (gate === null ? null : `rejected by ${gate}`);
  const [annotated] = await annotateWantedCandidates(deps, [candidatePreview(evaluated)]);
  const preview: WantedCandidateGrabPreview = {
    title: resolved.release.title,
    qualityLabel: evaluated.rating.label,
    approved: approvedByRules,
    overrideRequired,
    gate,
    reason,
    grabbed: annotated?.grabbed ?? null,
    inClient: annotated?.inClient ?? false,
  };

  if (preview.grabbed !== null || preview.inClient) {
    if (input.dryRun) {
      return { dryRun: true, decisionId: null, overrideUsed: false, preview, grab: null };
    }
    throw new HttpError(
      409,
      preview.grabbed !== null
        ? `this release was already grabbed (${preview.grabbed.state})`
        : "this release is already in your download client",
      {
        code: "already-grabbed",
        grabId: preview.grabbed?.grabId ?? null,
        state: preview.grabbed?.state ?? null,
        inClient: preview.inClient,
      },
    );
  }

  if (overrideRequired && gate !== null && MANUAL_OVERRIDE_BLOCKED_GATES.has(gate)) {
    if (input.dryRun) {
      return { dryRun: true, decisionId: null, overrideUsed: false, preview, grab: null };
    }
    throw new HttpError(
      422,
      reason ?? `candidate is blocked by ${gate}`,
      { code: "candidate-blocked", gate, reason, candidate: preview },
    );
  }
  if (overrideRequired && !input.override) {
    if (input.dryRun) {
      return { dryRun: true, decisionId: null, overrideUsed: false, preview, grab: null };
    }
    throw new HttpError(
      422,
      `candidate was rejected: ${reason ?? gate ?? "not approved"}`,
      { code: "candidate-rejected", gate, reason, overrideRequired: true, candidate: preview },
    );
  }
  const overrideUsed = overrideRequired && input.override;
  if (input.dryRun) {
    return { dryRun: true, decisionId: null, overrideUsed, preview, grab: null };
  }

  assertGrabDeliverable(deps, resolved.release.protocol);
  const decisionInput = approvedByRules
    ? evaluated.decision
    : {
        ...evaluated.decision,
        outcome: "approved" as const,
        gate: null,
        reasons: [],
        reason: "manual override",
      };
  const [decision] = recordDecisions([decisionInput]);
  if (decision === undefined) throw new Error("the approval decision could not be recorded");

  const grab = await grabCandidate(deps, {
    indexer: resolved.indexer,
    release: resolved.release,
    decisionId: decision.id,
  });
  try {
    journalAttempt(input.wanted, input.now, runId, "grabbed", {
      decisionId: decision.id,
      grabId: grab.id,
      releaseIdentity: decision.release?.identity ?? null,
      detail: resolved.release.title,
    });
  } catch (error) {
    deps.logger?.warn("the manual grab attempt could not be journaled", {
      wantedId: input.wanted.id,
      grabId: grab.id,
      reason: messageOf(error),
    });
  }
  try {
    const current = input.wantedStore.get(input.wanted.id);
    if (current !== null && (current.state === "wanted" || current.state === "found")) {
      input.wantedStore.setState(current.id, "grabbed", "grabbed manually", input.actor);
    }
  } catch (error) {
    deps.logger?.warn("the wanted item could not move to grabbed after a manual send", {
      wantedId: input.wanted.id,
      grabId: grab.id,
      reason: messageOf(error),
    });
  }
  return {
    dryRun: false,
    decisionId: decision.id,
    overrideUsed,
    preview,
    grab: {
      id: grab.id,
      state: grab.state,
      clientId: grab.clientId.length === 0 ? null : grab.clientId,
      clientItemId: grab.clientItemId,
      ...describedGrabEnd(grab),
      decisionId: decision.id,
    },
  };
}

/** Send a candidate from a wanted item through the same guarded path. */
export async function grabCandidate(
  deps: AcquisitionDeps,
  input: {
    readonly indexer: Indexer;
    readonly release: Release;
    readonly decisionId: number;
  },
): Promise<GrabRecord> {
  return performGrabRequest(
    deps,
    { decisionId: input.decisionId },
    { indexerId: input.indexer.id, release: input.release, indexer: input.indexer },
  );
}

export interface WantedAcquireTransports {
  readonly indexerCount: number;
  readonly search: (request: SearchRequest) => Promise<WantedAcquireSearchResult>;
  readonly grab: (input: WantedAcquireGrabInput) => Promise<WantedAcquireGrabResult>;
}

/**
 * The server's search and grab transports for the wanted-acquire pass, shared
 * by the scheduled job and the single-item route so both search the same
 * tier plan and send through the same guarded grab helper.
 */
export function wantedAcquireTransports(
  deps: AcquisitionDeps,
  options: { readonly settings: Settings; readonly logger?: Logger },
): WantedAcquireTransports {
  const source =
    deps.indexers !== undefined
      ? { indexers: deps.indexers, unavailable: [] }
      : deps.siteSearch !== undefined
        ? deps.siteSearch.source()
        : searchIndexers(deps.service, options.logger);
  const indexerById = new Map(source.indexers.map((indexer) => [indexer.id, indexer] as const));
  return {
    indexerCount: source.indexers.length,
    search: async (request: SearchRequest): Promise<WantedAcquireSearchResult> => {
      const result = await searchTiers(source.indexers, request, {
        settings: options.settings,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
      });
      return {
        candidates: result.candidates,
        outcomes: result.outcomes.map((outcome) => ({
          indexerId: outcome.indexerId,
          status: outcome.status,
          error: outcome.error,
        })),
        deadlineExceeded: result.deadlineExceeded,
      };
    },
    grab: async (input: WantedAcquireGrabInput): Promise<WantedAcquireGrabResult> => {
      const indexer = indexerById.get(input.candidate.origin.indexerId);
      if (indexer === undefined) {
        throw new Error(
          `indexer ${input.candidate.origin.indexerId} is no longer enabled for this run`,
        );
      }
      const grabRecord = await grabCandidate(deps, {
        indexer,
        release: input.candidate.origin.release,
        decisionId: input.decision.id,
      });
      return {
        grabId: grabRecord.id,
        state: grabRecord.state,
        clientId: grabRecord.clientId.length === 0 ? null : grabRecord.clientId,
      };
    },
  };
}

/** Subject ids of wanted items that already have an active grab in flight. */
export async function subjectIdsWithActiveGrabs(deps: AcquisitionDeps): Promise<Set<string>> {
  const active =
    deps.store.listActive === undefined
      ? await deps.store.listGrabs()
      : await deps.store.listActive();
  const subjects = new Set<string>();
  for (const grab of active) {
    if (grab.decisionId === null) continue;
    const decision = getDecision(grab.decisionId);
    if (decision !== null && decision.action === "grab") subjects.add(decision.subjectId);
  }
  return subjects;
}


/**
 * `approve: true` on a candidate grab records the approved decision the
 * importer needs; without it the body is sent unchanged to the guard.
 */
function approvedGrabBody(
  deps: AcquisitionDeps,
  body: Record<string, unknown>,
  candidateRef: CandidateGrabRef | null,
  resolved: ResolvedCandidate | null,
): Record<string, unknown> {
  if (body.approve !== undefined && typeof body.approve !== "boolean") {
    throw new HttpError(400, "approve must be a boolean", { field: "approve" });
  }
  let mediaTypeHint: MediaType | undefined;
  if (body.mediaType !== undefined && body.mediaType !== null) {
    if (!isMediaType(body.mediaType)) {
      throw new HttpError(400, "mediaType must be movie, tv or music", { field: "mediaType" });
    }
    mediaTypeHint = body.mediaType;
  }
  if (body.approve !== true) return body;
  if (body.decisionId !== undefined && body.decisionId !== null) {
    throw new HttpError(400, "send either decisionId or approve, not both", {
      field: "decisionId",
    });
  }
  if (candidateRef === null || resolved === null) {
    throw new HttpError(
      400,
      "approve needs a candidate reference so the server can judge the release",
      { field: "candidate" },
    );
  }
  const nowIso =
    deps.now === undefined ? new Date().toISOString() : new Date(deps.now()).toISOString();
  const target = manualTargetForRelease({
    release: resolved.release,
    ...(mediaTypeHint === undefined ? {} : { mediaType: mediaTypeHint }),
    indexerId: resolved.indexerId,
    guid: resolved.release.guid,
    now: nowIso,
  });
  if (target === null) {
    throw new HttpError(
      422,
      "This release cannot be filed as a movie, TV or music item; choose the matching search type, or grab it from the wanted item instead.",
      { code: "subject-unknown" },
    );
  }
  const preferredClientId =
    typeof body.clientId === "string" && body.clientId.trim().length > 0
      ? body.clientId.trim()
      : undefined;
  assertGrabDeliverable(deps, resolved.release.protocol, preferredClientId);
  const decision = recordDecisions([
    manualApprovedDecision({
      target,
      release: resolved.release,
      indexerId: resolved.indexerId,
      guid: resolved.release.guid,
      now: nowIso,
      reason: "manual grab from search",
      settings: effectiveSettings(),
    }),
  ])[0];
  if (decision === undefined) throw new Error("the manual approval could not be recorded");
  return { ...body, decisionId: decision.id };
}


/**
 * Refuse before anything is sent when no client can take this protocol, or the
 * preferred client is unknown/unusable. Shared with the manual approval paths
 * so an approval is never recorded for a grab no client could accept.
 */
function assertDeliverable(
  built: Pick<BuiltGrabManager, "clients" | "unavailable">,
  protocol: DownloadProtocol,
  preferredClientId: string | undefined,
): void {
  const clients = built.clients;
  if (preferredClientId !== undefined) {
    const known = clients.some((client) => client.id === preferredClientId);
    if (!known) {
      const refused = built.unavailable.find((entry) => entry.providerId === preferredClientId);
      if (refused !== undefined) {
        throw new HttpError(
          409,
          `client ${preferredClientId} cannot take a grab: ${refused.reason}`,
          { providerId: preferredClientId, reason: refused.reason },
        );
      }
      throw new HttpError(400, `no download client has id ${preferredClientId}`, {
        field: "clientId",
      });
    }
  }
  const candidates = clients.filter((client) => client.protocol === protocol);
  if (candidates.length === 0) {
    const message =
      clients.length === 0
        ? `no download client is available; configure one before grabbing a ${protocol} release`
        : `no available download client handles ${protocol} releases`;
    throw new HttpError(409, message, {
      protocol,
      clients: clients.length,
      unavailable: built.unavailable,
    });
  }
}

/**
 * Preflight for a manual approval: throws the same refusal a grab would when
 * no client can take the release, before the approval row is written.
 */
export function assertGrabDeliverable(
  deps: AcquisitionDeps,
  protocol: DownloadProtocol,
  preferredClientId?: string,
): void {
  assertDeliverable(buildGrabManager(deps, { protocol }), protocol, preferredClientId);
}

export async function handleAcquisition(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  deps: AcquisitionDeps,
): Promise<boolean> {
  if (path === "/api/acquisition/clients") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const resolution = resolveClients(deps.service, deps.logger);
    send(response, 200, {
      clients: resolution.views,
      unavailable: resolution.unavailable,
      ...(resolution.views.length === 0
        ? {
            note: "no download client is configured; add one under providers, then grab",
          }
        : {}),
    });
    return true;
  }

  if (path === "/api/acquisition/grab") {
    if (!requireMethod(request, response, ["POST"])) return true;

    const body = objectBody(await readJson(request), BODY_OBJECT_MESSAGE, { field: "body" });

    // Two ways to name a release: the CLI sends the release it already holds,
    // the dashboard sends a reference and lets the server fetch the link. Both
    // end in one `GrabRequestBody`, so the guard below cannot apply to one and
    // not the other.
    const candidateRef = candidateRefOf(body);
    if (candidateRef !== null && body.release !== undefined) {
      throw new HttpError(400, "send either release or candidate, not both", { field: "candidate" });
    }
    const resolved = candidateRef === null ? null : await resolveGrabCandidate(deps, candidateRef);
    const limits = effectiveSettings().acquisition;
    const requestedReleaseId =
      candidateRef !== null
        ? searchResultRef(candidateRef.indexerId, candidateRef.guid)
        : isRecord(body.release) && typeof body.release.id === "string"
          ? body.release.id
          : null;

    const grabBody = approvedGrabBody(deps, body, candidateRef, resolved);

    let grab: GrabRecord;
    try {
      grab = await performGrabRequest(deps, grabBody, resolved, limits);
    } catch (error) {
      if (error instanceof GrabQuotaError) {
        const { used, limit, windowMs } = error;
        const windowMinutes = windowMs / MS_PER_MINUTE;
        const details = { code: "rate-limited", used, limit, windowMinutes };
        appendEvent({ type: GRAB_REFUSED_EVENT, actor: "core:acquisition", payload: details });
        response.setHeader("retry-after", String(Math.ceil(windowMs / MS_PER_SECOND)));
        throw new HttpError(
          429,
          `${used} grabs in the last ${windowMinutes} minutes; the limit is ${limit}. Wait before retrying.`,
          details,
        );
      }
      if (error instanceof PendingSendError) {
        const details = { code: error.code, releaseId: requestedReleaseId };
        appendEvent({
          type: GRAB_REFUSED_EVENT,
          actor: "core:acquisition",
          subjectKind: "release",
          ...(requestedReleaseId === null ? {} : { subjectId: requestedReleaseId }),
          payload: details,
        });
        throw new HttpError(409, error.message, { code: error.code });
      }
      throw error;
    }

    send(response, 201, { grab: grabView(grab) });
    return true;
  }

  return false;
}
