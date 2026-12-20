import { num, en } from "./spec.js";

/** Indexer transport and admission. */
export const indexer = Object.freeze({
  requestTimeoutSeconds: num(
    "indexers.request_timeout_seconds",
    30,
    1,
    600,
    "How long one indexer request may run before it is treated as unavailable.",
    "seconds",
  ),
  retryCount: num(
    "indexers.retry_count",
    2,
    0,
    10,
    "Retries for an idempotent indexer read.",
    "count",
  ),
  minimumSeeders: num(
    "indexers.minimum_seeders",
    1,
    0,
    10_000,
    "A torrent below this is rejected before ranking.",
    "count",
  ),
  preferProtocol: en(
    "indexers.prefer_protocol",
    "any",
    ["torrent", "usenet", "any"] as const,
    "Preferred protocol when two candidates are otherwise equal.",
  ),
  capabilitiesTtlMs: num(
    null,
    6 * 60 * 60_000,
    0,
    7 * 24 * 60 * 60_000,
    "How long a caps snapshot is trusted.",
  ),
  /**
   * The delay a declarative definition may ask for between its own requests.
   *
   * A definition is untrusted data, so the number it declares is a *request*
   * that the interpreter clamps here rather than a promise it keeps. `0` means
   * the tracker set no pace of its own and the dispatcher's own spacing applies.
   */
  requestDelayMs: num(
    "indexers.request_delay_ms",
    0,
    0,
    60_000,
    "Delay a site definition asks for between its requests; a definition cannot ask for more.",
    "milliseconds",
  ),
});
