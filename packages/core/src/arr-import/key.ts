/**
 * The one place an import may read the app's own key.
 *
 * `/initialize.json` returns a credential when the app answers it. The scan
 * must never touch it; an
 * explicit, person-started import may, and only here. The value is returned to
 * the caller in memory, used as a header, and never included in an error.
 */

import { CONFIG } from "../config/index.js";
import { createHttpClient, HttpError } from "../http/index.js";
import { isRecord } from "../json.js";
import { ARR_KEY_MAX_LENGTH, type ArrFetch } from "./types.js";
import { arrTarget, normaliseApiRoot } from "./target.js";
import { trimmedText } from "../text/values.js";

export interface ArrInitialize {
  /** The exact API root, including any URL base; empty when the app did not name one. */
  readonly apiRoot: string;
  readonly apiKey: string;
  readonly version: string;
  readonly instanceName: string;
}

export const ARR_INITIALIZE_FAILURES = ["sign-in-required", "unreachable", "unexpected"] as const;
export type ArrInitializeFailure = (typeof ARR_INITIALIZE_FAILURES)[number];

export type ArrInitializeResult =
  | { readonly ok: true; readonly value: ArrInitialize }
  | { readonly ok: false; readonly reason: ArrInitializeFailure };

export interface ArrInitializeOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: ArrFetch | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Ask the app for `/initialize.json`.
 *
 * A 401/403 means the app wants a sign-in; the person pastes a key instead.
 * The response's body is never included in a failure, because it holds the key.
 */
export async function readArrInitialize(
  options: ArrInitializeOptions,
): Promise<ArrInitializeResult> {
  const target = arrTarget(options.baseUrl);
  const client = createHttpClient({
    baseUrl: target.href,
    headers: { accept: "application/json" },
    timeoutMs: options.timeoutMs ?? CONFIG.arrImport.timeoutMs.default,
    retries: 0,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  let body: unknown;
  try {
    body = await client.getJson("initialize.json", {
      retryable: false,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    if (HttpError.is(error)) {
      if (error.kind === "auth") {
        return { ok: false, reason: "sign-in-required" };
      }
      if (error.kind === "unreachable") return { ok: false, reason: "unreachable" };
    }
    return { ok: false, reason: "unexpected" };
  }

  if (!isRecord(body)) return { ok: false, reason: "unexpected" };
  const apiKey = trimmedText(body["apiKey"]);
  if (apiKey.length === 0 || apiKey.length > ARR_KEY_MAX_LENGTH) {
    return { ok: false, reason: "unexpected" };
  }

  return {
    ok: true,
    value: {
      apiKey,
      apiRoot: normaliseApiRoot(trimmedText(body["apiRoot"])),
      version: trimmedText(body["version"]),
      instanceName: trimmedText(body["instanceName"]),
    },
  };
}
