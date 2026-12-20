/**
 * Authenticated requests through the shared HTTP client.
 *
 * Time, redirects, retries, backoff and the byte cap stay the shared client's.
 * What this module adds is the definition's headers, the login session and the
 * single re-login when a site refuses the cookie. The retry is capped at one so
 * a site that refuses every attempt cannot loop.
 */

import { CONFIG } from "../../../config/index.js";
import { HttpError, type HttpClient, type HttpResponse } from "../../../http/index.js";
import { IndexerError } from "../../types.js";
import type { DefinitionCredential, IndexerDefinition } from "../types.js";
import type { DefinitionCredentials } from "./credentials.js";
import { indexerErrorFromHttp } from "./errors.js";
import { relativePath } from "./request.js";
import { DefinitionSession } from "./session.js";

export class DefinitionClient {
  private readonly http: HttpClient;
  private readonly owner: string;
  private readonly session: DefinitionSession;

  constructor(
    definition: IndexerDefinition,
    http: HttpClient,
    owner: string,
    credentials: DefinitionCredentials,
  ) {
    this.http = http;
    this.owner = owner;
    this.session = new DefinitionSession(definition, http, owner, credentials);
  }

  credentialFor(name: DefinitionCredential): string {
    return this.session.credentialFor(name);
  }

  async fetchJson(path: string, signal: AbortSignal | undefined): Promise<unknown> {
    return this.withSessionRetry(signal, () =>
      this.http.getJson(relativePath(path), {
        headers: this.session.headers("application/json"),
        ...(signal === undefined ? {} : { signal }),
      }),
    );
  }

  async fetchText(path: string, signal: AbortSignal | undefined): Promise<string> {
    return this.withSessionRetry(signal, () =>
      this.http.getText(relativePath(path), {
        headers: this.session.headers("text/html"),
        // A results page is a document, not a payload: parse it under the
        // caps-document bound instead of inheriting the 16 MiB torrent one.
        maxBytes: CONFIG.http.maxXmlBytes.default,
        ...(signal === undefined ? {} : { signal }),
      }),
    );
  }

  async request(
    url: string,
    accept: string,
    maxBytes: number,
    signal: AbortSignal | undefined,
    classify?: (error: HttpError) => IndexerError,
  ): Promise<HttpResponse> {
    return this.withSessionRetry(
      signal,
      () =>
        this.http.request({
          url,
          headers: this.session.headers(accept),
          maxBytes,
          ...(signal === undefined ? {} : { signal }),
        }),
      classify,
    );
  }

  /**
   * One request, with one re-login when the session has expired.
   *
   * A site that logs the session out answers with its login page or a 401; both
   * mean the cookie is gone, not that the definition is wrong. The retry is
   * capped at one so a site that refuses every attempt cannot loop.
   */
  private async withSessionRetry<T>(
    signal: AbortSignal | undefined,
    send: () => Promise<T>,
    classify?: (error: HttpError) => IndexerError,
  ): Promise<T> {
    const mapped = (error: HttpError): IndexerError =>
      classify?.(error) ?? indexerErrorFromHttp(error, `${this.owner} could not answer`);
    await this.session.ensure(signal);
    try {
      return await send();
    } catch (error) {
      const refused =
        (HttpError.is(error) && error.kind === "auth") ||
        (!HttpError.is(error) && IndexerError.is(error) && error.kind === "auth");
      if (!refused || !this.session.requiresAuth || !this.session.active) {
        if (HttpError.is(error)) throw mapped(error);
        throw error;
      }
      this.session.invalidate();
      await this.session.ensure(signal);
      try {
        return await send();
      } catch (retryError) {
        if (HttpError.is(retryError)) throw mapped(retryError);
        throw retryError;
      }
    }
  }
}
