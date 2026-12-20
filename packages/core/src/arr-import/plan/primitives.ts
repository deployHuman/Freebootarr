/**
 * Small pure helpers the planner shares across sections: reading text,
 * recognising a masked secret, normalising URLs and deriving stable ids.
 */

import { PROVIDER_ID_MAX_LENGTH } from "../../registry/types.js";
import { ARR_PROVIDER_FIELDS } from "../sources.js";
import { stripTrailingSlash, trimmedText } from "../../text/index.js";

export function firstText(fields: Readonly<Record<string, unknown>>, names: readonly string[]): string {
  for (const name of names) {
    const value = trimmedText(fields[name]);
    if (value.length > 0) return value;
  }
  return "";
}

/** A source secret's presence. The value is never copied, even if a fork sends it. */
export function secretPresent(fields: Readonly<Record<string, unknown>>, names: readonly string[]): boolean {
  for (const name of names) {
    const value = fields[name];
    // The mask is a non-empty string; any non-empty string means "the old app
    // holds a value". The value itself is never copied.
    if (typeof value === "string" && value.trim().length > 0) return true;
  }
  return false;
}

export function baseUrlOf(settings: Readonly<Record<string, unknown>>): string {
  const value = trimmedText(settings[ARR_PROVIDER_FIELDS.baseUrl]);
  return stripTrailingSlash(value);
}

export function urlEquivalent(left: string, right: string): boolean {
  const normalise = (value: string): string => {
    try {
      const url = new URL(value);
      url.hash = "";
      url.search = "";
      return url.toString().replace(/\/+$/, "");
    } catch {
      return stripTrailingSlash(value);
    }
  };
  return normalise(left) === normalise(right);
}

export function slug(value: string, fallback: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, PROVIDER_ID_MAX_LENGTH)
    .replace(/-+$/, "");
  return cleaned.length > 0 ? cleaned : fallback;
}

export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const suffixText = `-${suffix}`;
    const head = base
      .slice(0, PROVIDER_ID_MAX_LENGTH - suffixText.length)
      .replace(/-+$/, "");
    const candidate = `${head}${suffixText}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The host and port a base URL names, for a readable, stable provider id. */
export function hostSlug(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return url.port.length > 0 ? `${host}-${url.port}` : host;
  } catch {
    return "";
  }
}

/** A client's base URL from the *arr fields: scheme, host, port, and a path. */
export function composeClientBaseUrl(fields: Readonly<Record<string, unknown>>): string {
  const host = trimmedText(fields["host"]);
  if (host.length === 0) return "";
  const ssl = fields["useSsl"] === true;
  const scheme = ssl ? "https" : "http";
  const port = typeof fields["port"] === "number" && Number.isFinite(fields["port"])
    ? Math.trunc(fields["port"])
    : null;
  const path = firstText(fields, ["urlBase", "rpcPath"]).replace(/^\/+|\/+$/g, "");
  const hostPart = /^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `${scheme}://${host}`;
  let hasPort = false;
  try {
    hasPort = new URL(hostPart).port.length > 0;
  } catch {
    return "";
  }
  const withPort =
    port !== null && !hasPort ? `${hostPart.replace(/\/+$/, "")}:${port}` : hostPart;
  return `${withPort}${path.length > 0 ? `/${path}` : ""}`.replace(/\/+$/, "");
}

/** The URL a Torznab/Newznab row needs: the base and the API path it declared. */
export function composeIndexerBaseUrl(fields: Readonly<Record<string, unknown>>): string {
  const base = trimmedText(fields[ARR_PROVIDER_FIELDS.baseUrl]).replace(/\/+$/, "");
  if (base.length === 0) return "";
  const path = trimmedText(fields["apiPath"]).replace(/^\/+|\/+$/g, "");
  return path.length > 0 ? `${base}/${path}` : base;
}

/** The host a base URL names, or null when it is not a URL this build can use. */
export function hostnameOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return null;
  }
}
