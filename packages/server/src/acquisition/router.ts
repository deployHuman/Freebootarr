import type { IncomingMessage, ServerResponse } from "node:http";
import {
  GrabQuotaError,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  PendingSendError,
  appendEvent,
  effectiveSettings,
  isMediaType,
  manualApprovedDecision,
  manualTargetForRelease,
  recordDecisions,
  type GrabRecord,
  type MediaType,
} from "@freebootarr/core";
import {
  BODY_OBJECT_MESSAGE,
  HttpError,
  isRecord,
  objectBody,
  readJson,
  requireMethod,
  send,
} from "../http.js";
import { searchResultRef } from "../search-deps.js";
import {
  candidateRefOf,
  resolveGrabCandidate,
  type CandidateGrabRef,
  type ResolvedCandidate,
} from "./candidate.js";
import { resolveClients } from "./clients.js";
import { assertGrabDeliverable } from "./deliverable.js";
import type { AcquisitionDeps } from "./deps.js";
import { GRAB_REFUSED_EVENT, performGrabRequest } from "./grab-request.js";
import { grabView } from "./grab-view.js";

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
