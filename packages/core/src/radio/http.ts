/** Shared HTTP setup for built-in radio sources. */

import { CONFIG } from "../config/index.js";
import { createHttpClient, type HttpClient } from "../http/index.js";
import { stripTrailingSlash } from "../text/index.js";

export interface RadioHttpOptions {
  readonly fetch?: typeof fetch;
  readonly userAgent?: string;
  readonly timeoutMs?: number;
}

export function radioHttpClient(baseUrl: string, options: RadioHttpOptions): HttpClient {
  return createHttpClient({
    baseUrl: normalizeRadioBaseUrl(baseUrl),
    timeoutMs: options.timeoutMs ?? CONFIG.http.timeoutMs.default,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
  });
}

export function normalizeRadioBaseUrl(value: string): string {
  return stripTrailingSlash(value);
}
