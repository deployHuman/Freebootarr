/**
 * The bounded HTTP probe transport shared by discovery and storage scans.
 *
 * A stranger's answer is an observation, never an exception: a timeout, a
 * refused connection or a broken body resolve `{open:false}`. The one rejection
 * is the caller's own abort, because a cancelled scan is nobody waiting for an
 * answer, not a host that failed to give one.
 */

import { readCappedText } from "./client.js";

export interface BoundedProbeHttpOptions {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly timeoutMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly maxBytes: number;
  /** Label passed to `readCappedText`; carries no URL or query string. */
  readonly label: string;
  /** Response headers to keep, in the order the caller names them. */
  readonly captureHeaders: readonly string[];
  readonly body?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  /**
   * What a body error after the headers means. Discovery reports a cut-off
   * body as an unreachable host or timeout; storage keeps the open answer with
   * no body, matching its historical fingerprinted-headers semantics.
   */
  readonly bodyReadFailure: "fail" | "empty-body";
  /** Maps a thrown non-abort error to a failure code. */
  readonly classifyFailure?: ((error: unknown) => string) | undefined;
}

export type BoundedProbeHttpObservation =
  | {
      readonly open: true;
      readonly status: number;
      readonly body: string;
      readonly headers: Readonly<Record<string, string>>;
    }
  | { readonly open: false; readonly failure: string };

function errorName(error: unknown): string {
  return typeof error === "object" && error !== null && "name" in error
    ? String((error as { name?: unknown }).name)
    : "";
}

/**
 * The timeout falls back to discovery's vocabulary: the request controller
 * aborts with an `AbortError`, while a socket failure is simply unreachable.
 */
function classifyAbortAsTimeout(error: unknown): string {
  return errorName(error) === "AbortError" ? "timeout" : "unreachable";
}

/**
 * One bounded probe over plain HTTP.
 *
 * The per-probe timer and the caller's signal share the request controller, but
 * only the caller's abort is a rejection: a timer that fires is still the
 * timeout observation a scan reports. The body is a prefix read through the
 * shared cap — never `await response.text()`, which would allocate whatever a
 * stranger sends.
 */
export async function boundedProbeHttp(
  options: BoundedProbeHttpOptions,
): Promise<BoundedProbeHttpObservation> {
  const { signal } = options;
  signal?.throwIfAborted();
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetch(options.url, {
      method: options.method,
      redirect: "manual",
      signal: controller.signal,
      headers: options.headers,
      ...(options.body === undefined ? {} : { body: options.body }),
    });
    let body = "";
    let bodyReleased = false;
    try {
      signal?.throwIfAborted();
      try {
        body = await readCappedText(response, options.maxBytes, options.label);
      } catch (error) {
        // `readCappedText` releases the reader on every path; the body is done.
        bodyReleased = true;
        signal?.throwIfAborted();
        if (options.bodyReadFailure === "empty-body") {
          body = "";
        } else {
          throw error;
        }
      }
      bodyReleased = true;
      const headers: Record<string, string> = {};
      for (const name of options.captureHeaders) {
        const value = response.headers.get(name);
        if (value !== null) headers[name] = value;
      }
      return { open: true, status: response.status, body, headers };
    } finally {
      // A caller abort between the headers and the read would otherwise leave
      // the response body unconsumed, holding its socket until the fetch is GC'd.
      if (!bodyReleased) await response.body?.cancel().catch(() => undefined);
    }
  } catch (error) {
    // The controller aborts for two different reasons. A caller abort must not
    // be reported as a timeout; the scan is ending, not the host answering.
    signal?.throwIfAborted();
    return {
      open: false,
      failure: (options.classifyFailure ?? classifyAbortAsTimeout)(error),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    signal?.throwIfAborted();
  }
}
