/**
 * Decision, event and evaluation routes over the record.
 *
 * Validation happens here before the core query runs, so a bad filter word is
 * a 400 naming the field rather than an empty list.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ACTION,
  effectiveSettings,
  evaluateMediaCandidate,
  getDecision,
  isAction,
  isEventClassId,
  isGate,
  isOutcome,
  listEvents,
  qualityOfRating,
  queryDecisions,
  ratingDecisionScore,
  recordDecision,
  type DecisionInput,
  type Policies,
} from "@freebootarr/core";
import {
  HttpError,
  integerParam,
  mediaTypeParam,
  objectBody,
  queryValue,
  readJson,
  requireMediaType,
  requireMethod,
  requireText,
  send,
} from "./http.js";

export interface RecordRouteDeps {
  readonly policies: Policies;
}

export async function handleRecordRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: RecordRouteDeps,
): Promise<boolean> {
  if (path === "/api/decisions" && method === "GET") {
    const gate = queryValue(url, "gate");
    if (gate !== undefined && !isGate(gate)) throw new HttpError(400, "gate is not a known gate");
    const reasonCode = queryValue(url, "reasonCode");
    if (reasonCode !== undefined && !isGate(reasonCode)) {
      throw new HttpError(400, "reasonCode is not a known gate");
    }
    const action = queryValue(url, "action");
    if (action !== undefined && !isAction(action)) {
      throw new HttpError(400, "action is not a known action");
    }
    const outcome = queryValue(url, "outcome");
    if (outcome !== undefined && !isOutcome(outcome)) {
      throw new HttpError(400, "outcome is not a known outcome");
    }

    send(response, 200, {
      decisions: queryDecisions({
        mediaType: mediaTypeParam(url),
        subjectKind: queryValue(url, "subjectKind"),
        subjectId: queryValue(url, "subjectId"),
        action,
        outcome,
        gate,
        reasonCode,
        runId: queryValue(url, "runId"),
        releaseIdentity: queryValue(url, "releaseIdentity"),
        since: queryValue(url, "since"),
        until: queryValue(url, "until"),
        limit: integerParam(url, "limit"),
        offset: integerParam(url, "offset"),
      }),
    });
    return true;
  }

  if (path === "/api/decisions" && method === "POST") {
    const body = objectBody(await readJson(request), "body must be a decision object");
    send(response, 201, { decision: recordDecision(body as unknown as DecisionInput) });
    return true;
  }

  if (path === "/api/decisions") {
    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const decisionPath = /^\/api\/decisions\/(\d+)$/.exec(path);
  if (decisionPath !== null) {
    if (!requireMethod(request, response, ["GET"])) return true;
    const decision = getDecision(Number(decisionPath[1]));
    if (decision === null) throw new HttpError(404, "decision not found");
    send(response, 200, { decision });
    return true;
  }

  if (path === "/api/events") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const eventClass = queryValue(url, "eventClass");
    if (eventClass !== undefined && !isEventClassId(eventClass)) {
      throw new HttpError(400, "eventClass is not a known class");
    }
    const outcome = queryValue(url, "outcome");
    if (outcome !== undefined && !isOutcome(outcome)) {
      throw new HttpError(400, "outcome is not a known outcome");
    }
    const gate = queryValue(url, "gate");
    if (gate !== undefined && !isGate(gate)) {
      throw new HttpError(400, "gate is not a known gate");
    }
    const reasonCode = queryValue(url, "reasonCode");
    if (reasonCode !== undefined && !isGate(reasonCode)) {
      throw new HttpError(400, "reasonCode is not a known gate");
    }
    send(response, 200, {
      events: listEvents({
        afterId: integerParam(url, "afterId"),
        type: queryValue(url, "type"),
        eventClass,
        mediaType: mediaTypeParam(url),
        subjectId: queryValue(url, "subjectId"),
        runId: queryValue(url, "runId"),
        outcome,
        gate,
        reasonCode,
        releaseIdentity: queryValue(url, "releaseIdentity"),
        limit: integerParam(url, "limit"),
      }),
    });
    return true;
  }

  if (path === "/api/evaluate" && method === "POST") {
    const body = objectBody(await readJson(request));
    const mediaType = requireMediaType(body.mediaType);
    const settings = effectiveSettings();
    const { rating, validation } = evaluateMediaCandidate(
      deps.policies,
      mediaType,
      body.candidate,
      settings,
    );

    if (body.record !== true) {
      send(response, 200, { rating, validation });
      return true;
    }

    const subjectKind = requireText(body.subjectKind, "subjectKind");
    const subjectId = requireText(body.subjectId, "subjectId");
    const action = body.action === undefined ? ACTION.grab : body.action;
    if (!isAction(action)) throw new HttpError(400, "action is not a known action");

    const { components, score } = ratingDecisionScore(rating, settings, body.weights);

    const decision = recordDecision({
      mediaType,
      subjectKind,
      subjectId,
      subjectName: typeof body.subjectName === "string" ? body.subjectName : "",
      action,
      outcome: validation.outcome,
      gate: validation.gate,
      reasons: validation.reasons,
      quality: qualityOfRating(rating),
      components,
      score,
      runId: typeof body.runId === "string" ? body.runId : null,
      // A grab approval that names the release lets the ledger answer
      // "already grabbed?" without re-deriving the identity from a title.
      ...(body.release === undefined
        ? {}
        : { release: body.release as DecisionInput["release"] }),
    });

    send(response, 201, { decision, rating, validation });
    return true;
  }

  if (path === "/api/evaluate") {
    requireMethod(request, response, ["POST"]);
    return true;
  }

  return false;
}
