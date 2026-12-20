/**
 * Whether a mutating request came from this deployment's own page.
 *
 * There are no cookies in this API, so a cross-site request cannot carry a
 * token: with `auth.enabled` on, a foreign page asking for `Authorization` pays
 * a CORS preflight the server never grants. The remaining hole is the window
 * where auth is off — a loopback-only port is still reachable by a page the
 * operator has open in the same browser, and `readJson` parses any body as
 * JSON, so a `text/plain` form whose text happens to be valid JSON is a real
 * cross-site write.
 *
 * Three checks close it, cheapest first:
 *
 * 1. `Sec-Fetch-Site: cross-site` is set by browsers on a request from another
 *    site and cannot be forged by a page. It is the strongest single signal,
 *    and it is absent on curl and on older browsers, which is why it is not the
 *    only one.
 * 2. `Origin`, when present, must name this server. Browsers send it on every
 *    POST; a reverse proxy in front of this process may rewrite the `Host`
 *    header, which is why `general.base_url` is accepted as a second answer.
 * 3. A **POST** that carries a body must declare `application/json`. A form
 *    cannot set that media type, so all three form encodings are refused before
 *    any route sees them, and a body labelled `text/plain` cannot pass itself
 *    off as JSON either. The one exception is a named binary-upload route
 *    (`allowBinary`), which accepts `application/octet-stream`; a form cannot
 *    set that type either and a cross-site fetch would pay a CORS preflight.
 *    Only POST is checked: a form can issue no other method,
 *    so a page's `PUT`, `PATCH` or `DELETE` is a `fetch` the first two checks
 *    already answer, and a method a route does not allow must still be a 405
 *    with its `Allow` header rather than a media-type refusal. That second half
 *    is not theory: the first draft checked every method, and the definitions
 *    spec caught a `PUT` losing its 405.
 *
 * Reads are not checked: a cross-site read cannot be read back (same-origin
 * policy), and no GET route changes state. The one place a GET has an effect is
 * the event stream, whose ticket is a single-use credential already.
 */

import { JSON_MIME, OCTET_STREAM_MIME } from "./http.js";

export interface MutationOriginInput {
  readonly method: string;
  /** The request's `Host` header, if the client sent one. */
  readonly host: string | null;
  readonly origin: string | null;
  readonly secFetchSite: string | null;
  /** True when the request carries a body (`content-length` > 0 or chunked). */
  readonly hasBody: boolean;
  readonly contentType: string | null;
  /** `general.base_url`, resolved by the caller; empty when unset. */
  readonly baseUrl: string;
  /**
   * The route explicitly accepts a binary upload (`application/octet-stream`).
   * A form cannot set that media type and a cross-site fetch pays a preflight,
   * so the narrow exception keeps the form-post guard intact everywhere else.
   */
  readonly allowBinary?: boolean;
}

export const ORIGIN_REFUSAL_CODES = [
  "cross-site",
  "foreign-origin",
  "not-json",
] as const;
export type OriginRefusalCode = (typeof ORIGIN_REFUSAL_CODES)[number];

export interface OriginRefusal {
  readonly code: OriginRefusalCode;
  readonly message: string;
}

function hostOf(value: string): string | null {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return null;
  }
}

function isWrite(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

/**
 * Null when the request may proceed, otherwise the refusal to send.
 * `baseUrl` is allowed to be a bare host (`music.example.test`) as well as a
 * full URL, because both are what operators paste into that field.
 */
export function mutationOriginRefusal(input: MutationOriginInput): OriginRefusal | null {
  if (!isWrite(input.method)) return null;

  const site = (input.secFetchSite ?? "").trim().toLowerCase();
  if (site === "cross-site") {
    return {
      code: "cross-site",
      message:
        "a cross-site page may not write to this API; open the dashboard on the server's own address",
    };
  }

  const origin = (input.origin ?? "").trim();
  if (origin.length > 0) {
    const originHost = hostOf(origin);
    const allowed = new Set<string>();
    if (input.host !== null && input.host.length > 0) allowed.add(input.host.toLowerCase());
    const base = input.baseUrl.trim();
    if (base.length > 0) {
      const baseHost = hostOf(base.includes("://") ? base : `https://${base}`);
      if (baseHost !== null) allowed.add(baseHost);
    }
    // An `Origin` this build cannot parse is not a same-origin request. Only a
    // browser sends it, and a browser always sends an absolute URL.
    if (originHost === null || !allowed.has(originHost)) {
      return {
        code: "foreign-origin",
        message: `origin ${origin} is not this server`,
      };
    }
  }

  if (input.hasBody && input.method.toUpperCase() === "POST") {
    const type = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (type !== JSON_MIME && !(input.allowBinary === true && type === OCTET_STREAM_MIME)) {
      return {
        code: "not-json",
        message:
          "a POST with a body must send application/json; a form cannot set that type, which is what blocks a cross-site form post",
      };
    }
  }

  return null;
}
