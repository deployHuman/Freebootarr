import {
  ACTION,
  DOWNLOAD_PROTOCOL,
  EVENT_TYPE,
  IndexerError,
  MS_PER_MINUTE,
  acquisitionEnabled,
  appendEvent,
  checkGrabApproval,
  downloadCategoryFor,
  effectiveSettings,
  getDecision,
  infoHashFromMagnet,
  isDownloadProtocol,
  mediaEnabled,
  normaliseTorrentHash,
  type DownloadPayload,
  type DownloadProtocol,
  type GrabRecord,
  type Indexer,
  type Release,
} from "@freebootarr/core";
import { HttpError, isRecord, requireText } from "../http.js";
import { searchResultRef } from "../search-deps.js";
import type { ResolvedCandidate } from "./candidate.js";
import { assertDeliverable } from "./deliverable.js";
import type { AcquisitionDeps } from "./deps.js";
import { buildGrabManager } from "./grab-manager.js";

export const GRAB_REFUSED_EVENT = EVENT_TYPE.acquisitionGrabRefused;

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
    if (decision.action !== ACTION.grab) {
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
  const infoHash = protocol === DOWNLOAD_PROTOCOL.torrent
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
      type: EVENT_TYPE.acquisitionGrabUnapproved,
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
