/**
 * Redirect hop rewriting for the outbound HTTP client.
 *
 * A credential meant for the API host must not travel to a CDN the feed
 * named; the origin lock allows the hop, not the secret. 303 always becomes a
 * GET; 301/302 on a POST is the historical rewrite; 307/308 keep the body.
 */

import { HttpError } from "./types.js";

export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

export function redirectTarget(
  current: URL,
  location: string,
  label: string,
  status: number,
): URL {
  try {
    return new URL(location, current);
  } catch (cause) {
    throw new HttpError("invalid-response", `${label} redirected to an unusable location`, {
      cause,
      status,
    });
  }
}

export interface RedirectRequestState {
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | Uint8Array | undefined;
}

export function rewriteRedirectRequest(
  previous: RedirectRequestState & { readonly url: URL },
  status: number,
  next: URL,
): RedirectRequestState {
  let { method, headers, body } = previous;

  if (next.origin !== previous.url.origin) {
    headers = new Headers(headers);
    for (const name of ["authorization", "cookie", "proxy-authorization"]) {
      headers.delete(name);
    }
  }

  if (
    status === 303 ||
    ((status === 301 || status === 302) && method === "POST")
  ) {
    method = "GET";
    body = undefined;
    headers = new Headers(headers);
    headers.delete("content-type");
    headers.delete("content-length");
  }

  return { method, headers, body };
}
