/**
 * qBittorrent's HTTP session: the cookie login, the one retry after a 403 and
 * the translation of transport failures into the download client's vocabulary.
 *
 * Three facts shape this file. Its only session state is a cookie, and a 403
 * means "this cookie is no longer accepted" — answered with exactly one fresh
 * login and one retry, never a loop. The adapter made one attempt per exchange
 * and recovered a stale session itself, so the shared client's retry count stays
 * zero. A WebUI redirect is not a qBittorrent API answer, so redirects stay
 * manual.
 */

import { CONFIG } from "../../config/index.js";
import { messageOf } from "../../errors.js";
import {
  createHttpClient,
  HttpError,
  type HttpClient,
  type HttpResponse,
} from "../../http/index.js";
import type { Logger } from "../../logs/logger.js";
import { ClientError } from "../types.js";
import {
  refusal,
  RefusedAnswer,
  responseBody,
  retryAfterMs,
} from "./responses.js";

export interface RequestSpec {
  readonly method: "GET" | "POST";
  readonly body?: string | Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * True for a request that changes state. A timeout on one of those may have
   * been applied, so the error must say so rather than look like a refusal the
   * manager may fail over.
   */
  readonly mutating?: boolean;
}

/** The narrow seam the operation modules use to talk to the WebUI. */
export interface QbittorrentTransport {
  send(path: string, spec: RequestSpec, what: string): Promise<HttpResponse>;
}

export interface QbittorrentSessionOptions {
  readonly clientId: string;
  readonly baseUrl: string;
  readonly origin: string;
  readonly username: string;
  readonly password: string;
  readonly timeoutMs: number | undefined;
  readonly logger: Logger;
  readonly fetch?: typeof fetch | undefined;
}

function setCookieHeaders(headers: Headers): readonly string[] {
  const getSetCookie = (headers as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === "function") return getSetCookie.call(headers);
  const raw = headers.get("set-cookie");
  return raw === null ? [] : raw.split(/,(?=[^;]+=)/);
}

/**
 * v5 sets `QBT_SID_<port>` when configured, so the name the server chose is
 * reused instead of assuming `SID`.
 */
function sessionCookie(headers: Headers): string | null {
  for (const header of setCookieHeaders(headers)) {
    const pair = header.split(";", 1)[0]?.trim() ?? "";
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (name.length > 0 && value.length > 0) return `${name}=${value}`;
  }
  return null;
}

export class HttpQbittorrentSession implements QbittorrentTransport {
  private readonly clientId: string;
  private readonly baseUrl: string;
  private readonly origin: string;
  private readonly username: string;
  private readonly password: string;
  private readonly http: HttpClient;
  private readonly logger: Logger;

  private cookie: string | null = null;
  private loginInFlight: Promise<void> | null = null;

  constructor(options: QbittorrentSessionOptions) {
    this.clientId = options.clientId;
    this.baseUrl = options.baseUrl;
    this.origin = options.origin;
    this.username = options.username;
    this.password = options.password;
    this.logger = options.logger;
    this.http = createHttpClient({
      baseUrl: this.baseUrl,
      timeoutMs: options.timeoutMs,
      // The adapter made exactly one attempt per exchange and recovered a
      // stale session itself, so the shared client's retry count stays zero.
      retries: 0,
      // A WebUI redirect is not a qBittorrent API answer.
      maxRedirects: 0,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async send(path: string, spec: RequestSpec, what: string): Promise<HttpResponse> {
    await this.ensureLogin();
    try {
      return await this.dispatch(path, spec, what);
    } catch (error) {
      if (!(error instanceof RefusedAnswer) || error.status !== 403) throw error;

      // A 403 is "this cookie is no longer accepted". One fresh login, one
      // retry; anything after that is the caller's problem, not a login storm.
      this.logger.warn("re-login after 403", { clientId: this.clientId });
      this.cookie = null;
      await this.ensureLogin();
      return await this.dispatch(path, spec, what);
    }
  }

  private async ensureLogin(): Promise<void> {
    if (this.cookie !== null) return;
    const inFlight = this.loginInFlight;
    if (inFlight !== null) {
      await inFlight;
      return;
    }
    const attempt = this.login();
    this.loginInFlight = attempt;
    try {
      await attempt;
    } finally {
      this.loginInFlight = null;
    }
  }

  private async login(): Promise<void> {
    const form = new URLSearchParams({
      username: this.username,
      password: this.password,
    }).toString();

    const response = await this.dispatch(
      "/api/v2/auth/login",
      {
        method: "POST",
        body: form,
        headers: { "content-type": "application/x-www-form-urlencoded" },
      },
      "signing in",
    );
    const body = responseBody(response, "the sign-in response");

    if (response.status !== 200 && response.status !== 204) {
      throw refusal(
        response.status,
        retryAfterMs(response.headers.get("retry-after")),
        "signing in",
      );
    }

    const cookie = sessionCookie(response.headers);
    // Never echo the credentials back: the message is the whole diagnosis.
    if (body.trim() === "Fails." || cookie === null) {
      throw new ClientError("auth", "qBittorrent refused the sign-in; check the credentials");
    }
    this.cookie = cookie;
    this.logger.debug("login succeeded", { clientId: this.clientId });
  }

  /** One exchange; every failure leaves here in the port's own vocabulary. */
  private async dispatch(
    path: string,
    spec: RequestSpec,
    what: string,
  ): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      ...spec.headers,
      // qBittorrent rejects a request whose Referer does not match Host, which
      // is how it defends the API against cross-site form posts.
      referer: this.origin,
    };
    if (this.cookie !== null) headers["cookie"] = this.cookie;

    try {
      return await this.http.request({
        url: `${this.baseUrl}${path}`,
        method: spec.method,
        headers,
        ...(spec.body === undefined ? {} : { body: spec.body }),
        mutating: spec.mutating === true,
        maxBytes: CONFIG.http.maxJsonBytes.default,
      });
    } catch (error) {
      throw this.translate(error, path, spec, what);
    }
  }

  private translate(
    error: unknown,
    path: string,
    spec: RequestSpec,
    what: string,
  ): ClientError {
    if (!HttpError.is(error)) {
      return new ClientError("unavailable", `the request to ${path} failed: ${messageOf(error)}`, {
        cause: error,
        mayHaveLanded: spec.mutating === true,
      });
    }
    // A body read that failed after the headers arrived is a read failure, not
    // an answer from the client — even though the status was a 2xx.
    if (
      error.kind === "too-large" ||
      (error.status !== null && error.status >= 200 && error.status < 300)
    ) {
      return new ClientError(
        "unavailable",
        `reading ${what} failed: ${messageOf(error.cause ?? error)}`,
        { cause: error },
      );
    }
    if (error.status !== null) {
      return refusal(error.status, error.retryAfterMs, what);
    }
    return new ClientError(
      "unavailable",
      `the request to ${path} failed: ${messageOf(error.cause ?? error)}`,
      { cause: error, mayHaveLanded: spec.mutating === true },
    );
  }
}
