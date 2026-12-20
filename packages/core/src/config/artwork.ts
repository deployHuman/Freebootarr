import { num, bool } from "./spec.js";

/**
 * The artwork cache: one local copy of every provider image the catalog
 * references, in a directory of its own rather than inside a media folder.
 *
 * The library stays read-only. A poster is fetched once, kept under a
 * content-addressed name beside a small sidecar that records where it came
 * from and when, and served from disk after that. That is what makes a
 * catalog page work offline and makes a later copy into the library a local
 * file move instead of a second download. Every number here is a bound on
 * that directory: the images are the only unbounded external bytes the
 * product stores.
 */
export const artwork = Object.freeze({
  enabled: bool(
    "artwork.enabled",
    true,
    "Copy provider artwork into the artwork cache so posters work offline and can be copied into the library later. Off falls back to the provider redirect.",
  ),
  maxImageMb: num(
    "artwork.max_image_mb",
    10,
    1,
    100,
    "Largest single image the cache will store. A bigger response is refused rather than truncated.",
    "megabytes",
  ),
  maxTotalMb: num(
    "artwork.max_total_mb",
    4096,
    64,
    1_048_576,
    "Soft ceiling for the whole cache. Pruning removes the oldest images above it.",
    "megabytes",
  ),
  retentionDays: num(
    "artwork.retention_days",
    365,
    0,
    3_650,
    "How long a cached image is kept. 0 keeps every image until the size ceiling forces a prune.",
    "days",
  ),
  fetchTimeoutMs: num(
    "artwork.fetch_timeout_ms",
    30_000,
    1_000,
    120_000,
    "Longest one artwork download may run.",
    "milliseconds",
  ),
  maxPerRun: num(
    "artwork.max_per_run",
    200,
    1,
    5_000,
    "Most images one backfill run fetches. One run is one deliberate click, not a crawl.",
    "count",
  ),
  /**
   * Structural, not operator-editable: a catalog page asks for one poster per
   * card, and without a ceiling a first visit opens a request per title. Two
   * is enough to keep a page filling and low enough that a provider sees a
   * person browsing, not a crawler.
   */
  fetchConcurrency: num(
    null,
    2,
    1,
    8,
    "Artwork downloads in flight at once, across every request in the process.",
  ),
});
