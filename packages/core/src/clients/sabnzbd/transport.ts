/**
 * SABnzbd's HTTP calls.
 *
 * The API key is a query parameter on every call, so the transport builds the
 * URL and keeps the key out of errors and messages: the shared transport's
 * cause chain is dropped and client text is redacted before it is repeated.
 */

import { CONFIG } from "../../config/index.js";
import type { HttpClient, HttpResponse } from "../../http/index.js";
import { decodeResponse, translateSabError } from "./responses.js";

export interface SabCallOptions {
  readonly method?: "GET" | "POST";
  /** Named so a failure can identify the operation without printing the URL. */
  readonly what: string;
  /** A request that changes client state; a timeout may have been applied. */
  readonly mutating?: boolean;
  readonly body?: string | Uint8Array;
  readonly contentType?: string;
}

export interface SabTransportOptions {
  readonly apiKey: string;
  readonly http: HttpClient;
}

export class SabTransport {
  private readonly apiKey: string;
  private readonly http: HttpClient;

  constructor(options: SabTransportOptions) {
    this.apiKey = options.apiKey;
    this.http = options.http;
  }

  redact(text: string): string {
    return text.split(this.apiKey).join("[redacted]");
  }

  async call(
    mode: string,
    params: Readonly<Record<string, string | undefined>>,
    options: SabCallOptions,
  ): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ mode, output: "json", apikey: this.apiKey });
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value.length === 0) continue;
      query.set(key, value);
    }

    let response: HttpResponse;
    try {
      response = await this.http.request({
        // Relative on purpose: a configured path prefix such as `/sabnzbd`
        // survives, and the key stays in the query where the protocol puts it.
        url: `api?${query.toString()}`,
        method: options.method ?? "GET",
        headers:
          options.contentType === undefined ? undefined : { "content-type": options.contentType },
        body: options.body,
        // A mutating call is never retried: a second add is a second download.
        retryable: options.mutating === true ? false : undefined,
        mutating: options.mutating === true,
        maxBytes: CONFIG.http.maxJsonBytes.default,
      });
    } catch (error) {
      throw translateSabError(error, options.what, options.mutating === true);
    }

    return decodeResponse(response, options.what, (text) => this.redact(text));
  }
}
