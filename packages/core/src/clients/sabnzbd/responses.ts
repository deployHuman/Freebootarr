/**
 * SABnzbd's answer parsing.
 *
 * The API key travels as a query parameter, which means it lands in every URL
 * the transport builds; no message, log line or `cause` may carry that URL,
 * and client-provided text is scrubbed against the key before it is repeated.
 */

import type { HttpResponse } from "../../http/index.js";
import { asRecord } from "../../json.js";
import { translateHttpError } from "../transport.js";
import { ClientError } from "../types.js";
import { asString } from "../values.js";

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * SABnzbd answers a repeat add with "Duplicate NZB" when its own duplicate
 * detection is on. The wording is the only signal the protocol gives, so it is
 * the only one used.
 */
export function isDuplicateRefusal(error: unknown): boolean {
  return (
    ClientError.is(error) && error.kind === "rejected" && /duplicate/i.test(error.message)
  );
}

export function firstId(body: Record<string, unknown>): string | null {
  const ids = body["nzo_ids"];
  if (!Array.isArray(ids)) return null;
  for (const value of ids) {
    const id = asString(value)?.trim() ?? "";
    if (id.length > 0) return id;
  }
  return null;
}

/**
 * A `status: false` answer with no `error`.
 *
 * SABnzbd's add result is one value — its own `ERROR` — for "rejected as a
 * duplicate" and for "could not process this file", and the API sends no text
 * with it. The answer therefore does not say whether a job exists: it is an
 * unknown outcome, not a refusal, and the manager must not fail over into a
 * second download on it.
 */
export class UnexplainedRefusal extends ClientError {
  constructor(message: string) {
    super("unavailable", message, { mayHaveLanded: true });
  }
}

export function decodeResponse(
  response: HttpResponse,
  what: string,
  redact: (text: string) => string,
): Record<string, unknown> {
  const text = response.text();
  const body = asRecord(tryJson(text));

  if (body !== null) {
    if (body["status"] === false) throw refusalAnswer(body["error"], what, redact);
    return body;
  }

  // SABnzbd answers a missing or rejected key with `error: API Key ...` as
  // plain text when the request never reached the JSON layer.
  if (/api\s*key/i.test(text)) {
    throw new ClientError("auth", `${what}: SABnzbd refused the API key`);
  }
  if (text.trim().length === 0) {
    // Some mutations answer with an empty body. "No refusal" is not a
    // refusal; a caller that needs a field will find it missing.
    return {};
  }
  throw new ClientError("unavailable", `${what}: the client sent a response that is not JSON`);
}

export function refusalAnswer(
  value: unknown,
  what: string,
  redact: (text: string) => string,
): ClientError {
  // Client text is repeated only after the key is scrubbed out of it: a
  // mirroring proxy can echo the query string in an error.
  const message = redact(asString(value)?.trim() ?? "");
  if (/api\s*key/i.test(message)) {
    return new ClientError("auth", `${what}: SABnzbd refused the API key`);
  }
  if (/categor/i.test(message)) {
    return new ClientError("no-category", `${what}: ${message}`);
  }
  if (message.length === 0) {
    return new UnexplainedRefusal(`${what}: the client refused it without saying why`);
  }
  return new ClientError("rejected", `${what}: ${message}`);
}

export function translateSabError(error: unknown, what: string, mutating: boolean): ClientError {
  // The cause chain is deliberately dropped: the shared transport quotes the
  // request it could not finish, and that request carries the API key.
  return translateHttpError(error, what, mutating, {
    auth: "SABnzbd refused the API key",
    rateLimited: "SABnzbd",
    unreachable: "SABnzbd",
    includeCause: false,
  });
}
