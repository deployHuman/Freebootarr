import { num } from "./spec.js";

/**
 * One search across every configured indexer.
 *
 * A fan-out is bounded in three dimensions so one slow site cannot become a
 * slow product: how many indexers run at once, how long one may take, and
 * how long the whole call may take.
 */
export const search = Object.freeze({
  concurrency: num(
    "search.concurrency",
    4,
    1,
    32,
    "Indexers one multi-indexer search queries at the same time.",
    "count",
  ),
  perIndexerTimeoutMs: num(
    "search.per_indexer_timeout_ms",
    30_000,
    1_000,
    300_000,
    "An indexer slower than this is reported as timed out and its results are dropped.",
    "milliseconds",
  ),
  deadlineMs: num(
    "search.deadline_ms",
    45_000,
    1_000,
    900_000,
    "Ceiling on the whole multi-indexer search. It must exceed the per-indexer timeout to be useful.",
    "milliseconds",
  ),
  /**
   * Releases one indexer may contribute to a single search.
   *
   * Merging parses every release whose protocol supplies no info-hash, so the
   * merge cost is linear in what the sites return. An adapter that answers
   * with an unbounded list — a paging bug, a misread field, a page treated as
   * a result set — turned one search into minutes of title parsing with the
   * event loop blocked: the process looked hung and needed a restart. A search
   * that returns more than this from one site is not a better search, so the
   * excess is dropped, named in that indexer's outcome, and logged.
   */
  maxReleasesPerIndexer: num(
    "search.max_releases_per_indexer",
    2_000,
    50,
    50_000,
    "Releases one indexer may contribute to a search; the rest are dropped and reported.",
    "count",
  ),
  /**
   * One direct site's page size. Knaben answers at most this many rows and
   * defaults to half of it, so the numbers belong with the other search
   * limits rather than inside the adapter that happens to know them.
   */
  knabenMaxResults: num(
    "search.knaben_max_results",
    100,
    10,
    1_000,
    "Most rows one Knaben search asks for.",
    "count",
  ),
  knabenDefaultResults: num(
    "search.knaben_default_results",
    50,
    10,
    1_000,
    "Rows a Knaben search asks for when the caller names no limit.",
    "count",
  ),
});
