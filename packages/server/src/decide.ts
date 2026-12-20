/**
 * Decision routes that explain, rather than decide.
 *
 * `POST /api/evaluate` already answers "what would happen to this candidate".
 * What was missing is the rulebook: a caller can see that quality beat bitrate
 * but not which rule was consulted first, and an ordering nobody can read is an
 * ordering nobody can argue with. So this module exposes the comparator as data.
 *
 * It answers from `COMPARATOR_STEPS` itself, not from a copy. A hand-written
 * description of the order would be correct on the day it was written and wrong
 * the first time a step moved.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { COMPARATOR_STEPS } from "@freebootarr/core";
import { HttpError, send } from "./http.js";

export async function handleDecide(
  _request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  method: string,
): Promise<boolean> {
  if (path !== "/api/decide/comparator") return false;
  if (method !== "GET") throw new HttpError(405, "method not allowed", { allow: "GET" });

  send(response, 200, {
    // The order is the contract: index 0 decides unless it ties.
    steps: COMPARATOR_STEPS.map((step, index) => ({ index, step })),
    note: "Earlier steps win. A tie falls through to the next.",
  });
  return true;
}
