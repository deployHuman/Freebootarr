/**
 * Login, session cookie and header assembly.
 *
 * The session is one cookie header, established lazily by the declared login
 * form and reused until a request is refused. `DefinitionClient` decides when a
 * refusal means the cookie is gone; this module owns the cookie itself.
 */

import { CONFIG } from "../../../config/index.js";
import { HttpError, type HttpClient } from "../../../http/index.js";
import { IndexerError } from "../../types.js";
import { parseHtml, selectFirst, textContent } from "../html.js";
import type { DefinitionCredential, IndexerDefinition } from "../types.js";
import { credentialFor, declaredHeaders, type DefinitionCredentials } from "./credentials.js";
import { indexerErrorFromHttp } from "./errors.js";
import { relativePath } from "./request.js";

/**
 * The `name=value` pairs a response set, in the order it set them.
 *
 * Only the pair is kept: attributes such as `Path` and `HttpOnly` belong to a
 * browser's policy, and this client has exactly one origin to send them to.
 */
function cookiesFrom(headers: Headers): string[] {
  const raw =
    typeof (headers as { getSetCookie?: () => string[] }).getSetCookie === "function"
      ? (headers as { getSetCookie: () => string[] }).getSetCookie()
      : (headers.get("set-cookie") === null ? [] : [headers.get("set-cookie") as string]);
  return raw
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter((entry) => entry.length > 0);
}

export class DefinitionSession {
  private readonly definition: IndexerDefinition;
  private readonly http: HttpClient;
  private readonly owner: string;
  private readonly credentials: DefinitionCredentials;
  /** The session a login established; one cookie header, reused until refused. */
  private session: string | null = null;
  private loggingIn: Promise<string | null> | null = null;

  constructor(
    definition: IndexerDefinition,
    http: HttpClient,
    owner: string,
    credentials: DefinitionCredentials,
  ) {
    this.definition = definition;
    this.http = http;
    this.owner = owner;
    this.credentials = credentials;
  }

  /** Whether the definition declares a login at all. */
  get requiresAuth(): boolean {
    return this.definition.auth !== undefined;
  }

  /** Whether a login has established a cookie that later requests carry. */
  get active(): boolean {
    return this.session !== null;
  }

  /** Forget the cookie after a request was refused as unauthenticated. */
  invalidate(): void {
    this.session = null;
  }

  /** The stored credential a login field asks for, or a refusal naming it. */
  credentialFor(name: DefinitionCredential): string {
    return credentialFor(this.credentials, name, this.owner);
  }

  headers(accept: string): Record<string, string> {
    return {
      accept,
      ...declaredHeaders(this.definition, this.owner, this.credentials),
      ...(this.session === null ? {} : { cookie: this.session }),
    };
  }

  /**
   * Log in once and keep the cookie.
   *
   * Two requests, both of which a form login needs: the page first, because a
   * site often sets its session cookie there and validates it on the POST, then
   * the form itself. The POST is sent with `redirects: "manual"` so the hop that
   * carries `set-cookie` is observed rather than followed and discarded.
   *
   * A 2xx answer is read: a page that still shows the failure selector is a
   * refused credential even though the status was fine, which is how most PHP
   * logins report a wrong password.
   */
  private async login(signal: AbortSignal | undefined): Promise<string | null> {
    const auth = this.definition.auth;
    if (auth === undefined) return null;
    if (this.session !== null) return this.session;
    if (this.loggingIn !== null) return this.loggingIn;

    this.loggingIn = (async () => {
      const jar = new Map<string, string>();
      const absorb = (headers: Headers): void => {
        for (const pair of cookiesFrom(headers)) {
          const at = pair.indexOf("=");
          if (at > 0) jar.set(pair.slice(0, at), pair.slice(at + 1));
        }
      };
      const cookieHeader = (): string =>
        [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");

      const form = new URLSearchParams();
      for (const [field, credential] of Object.entries(auth.fields)) {
        form.set(field, this.credentialFor(credential));
      }

      try {
        const form_page = await this.http.request({
          url: relativePath(auth.path),
          headers: this.headers("text/html"),
          redirects: "manual",
          // A login page is a document, not a payload: same bound as the
          // results page, not the 16 MiB torrent one.
          maxBytes: CONFIG.http.maxXmlBytes.default,
          ...(signal === undefined ? {} : { signal }),
        });
        absorb(form_page.headers);

        const response = await this.http.request({
          url: relativePath(auth.path),
          method: "POST",
          headers: {
            ...this.headers("text/html"),
            "content-type": "application/x-www-form-urlencoded",
            ...(jar.size === 0 ? {} : { cookie: cookieHeader() }),
          },
          body: form.toString(),
          redirects: "manual",
          retryable: false,
          maxBytes: CONFIG.http.maxXmlBytes.default,
          ...(signal === undefined ? {} : { signal }),
        });
        absorb(response.headers);

        if (response.status >= 300 && response.status < 400) {
          // The usual success answer. The cookie the hop set is the session; if
          // it set none, an existing one from the page request is what it kept.
          if (jar.size === 0) {
            throw new IndexerError("auth", `${this.owner} accepted the login but set no session cookie`);
          }
          return cookieHeader();
        }
        if (response.status < 200 || response.status >= 300) {
          throw new IndexerError("auth", `${this.owner} refused the login (HTTP ${response.status})`);
        }

        const answered = parseHtml(response.text());
        if (auth.failureSelector !== undefined) {
          const failure = selectFirst(answered, auth.failureSelector);
          if (failure !== null) {
            const detail = textContent(failure);
            throw new IndexerError(
              "auth",
              `${this.owner} refused the login${detail.length === 0 ? "" : `: ${detail}`}`,
            );
          }
        }
        if (auth.successSelector !== undefined && selectFirst(answered, auth.successSelector) === null) {
          throw new IndexerError(
            "auth",
            `${this.owner} answered the login without the page a signed-in session shows`,
          );
        }
        if (jar.size === 0) {
          throw new IndexerError("auth", `${this.owner} accepted the login but set no session cookie`);
        }
        return cookieHeader();
      } catch (error) {
        if (HttpError.is(error)) throw indexerErrorFromHttp(error, `${this.owner} could not log in`);
        throw error;
      }
    })().finally(() => {
      this.loggingIn = null;
    });

    this.session = await this.loggingIn;
    return this.session;
  }

  /** Establish the session when the definition has one, before a site request. */
  async ensure(signal: AbortSignal | undefined): Promise<string | null> {
    if (!this.requiresAuth) return null;
    return this.login(signal);
  }
}
