/**
 * One request, every indexer, one list.
 *
 * The call is bounded three ways and none of them is a literal: concurrency,
 * one indexer's timeout and the whole call's deadline all come from
 * `CONFIG.search.*` unless the caller passes an override.
 *
 * Failure is per indexer. A timeout, a refusal (`unsupported`) or any other
 * `IndexerError` becomes an outcome row, never a rejected call: a fan-out that
 * fails because one site is down solves nothing the caller could not solve by
 * asking that one site. A refused mode is a legitimate declaration and is
 * reported as `refused`, not as an error.
 *
 * A timed-out indexer's results are **dropped**, not included as partial.
 * A partial list is indistinguishable from a complete one to the caller, so
 * `indexerCount` would silently understate "3 of 5 indexers had this", and the
 * surviving rows would depend on how far the clock had moved — which is the
 * one thing a reproducible decision record cannot have. A late answer is
 * therefore ignored, not merged.
 *
 * A timed-out indexer is aborted through the port's optional `signal`, so the
 * adapter's request is cancelled instead of outliving the call. The race alone
 * only stops us waiting for it; its eventual settlement is consumed so it
 * cannot surface as an unhandled rejection.
 */

import { CONFIG } from "../config/index.js";
import {
  IndexerError,
  type Indexer,
  type Release,
  type SearchRequest,
} from "../indexers/index.js";
import { loggerFor } from "../logs/root.js";
import { requirePositiveInteger } from "../validators.js";
import { mergeCandidates, type IndexerCopy } from "./merge.js";
import type {
  IndexerSearchOutcome,
  SearchAllOptions,
  SearchAllResult,
  SearchClock,
} from "./types.js";

/** The process clock a live search uses; tests inject their own. */
export const SEARCH_SYSTEM_CLOCK: SearchClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function describeFailure(failure: unknown): string {
  if (failure instanceof Error) return failure.message;
  try {
    return String(failure);
  } catch {
    return "unprintable failure";
  }
}

interface CompletedAnswer {
  readonly kind: "releases";
  readonly releases: readonly Release[];
}
type CutShort = { readonly kind: "timeout" } | { readonly kind: "deadline" };

function outcomeContext(outcome: IndexerSearchOutcome): Record<string, unknown> {
  return {
    indexer: outcome.indexerId,
    status: outcome.status,
    releases: outcome.releaseCount,
    ms: outcome.durationMs,
    ...(outcome.errorKind === null ? {} : { errorKind: outcome.errorKind }),
    ...(outcome.error === null ? {} : { error: outcome.error }),
  };
}

/**
 * Queries every indexer and merges what comes back.
 *
 * `options.logger` is for tests and for a caller with its own bound child;
 * production uses the one root logger, as every other module does.
 */
export async function searchAll(
  indexers: readonly Indexer[],
  request: SearchRequest,
  options: SearchAllOptions = {},
): Promise<SearchAllResult> {
  const concurrency = requirePositiveInteger(
    options.concurrency ?? CONFIG.search.concurrency.default,
    "concurrency",
  );
  const perIndexerTimeoutMs = requirePositiveInteger(
    options.perIndexerTimeoutMs ?? CONFIG.search.perIndexerTimeoutMs.default,
    "perIndexerTimeoutMs",
  );
  const deadlineMs = requirePositiveInteger(
    options.deadlineMs ?? CONFIG.search.deadlineMs.default,
    "deadlineMs",
  );
  const maxReleasesPerIndexer = requirePositiveInteger(
    options.maxReleasesPerIndexer ?? CONFIG.search.maxReleasesPerIndexer.default,
    "maxReleasesPerIndexer",
  );
  const clock = options.clock ?? SEARCH_SYSTEM_CLOCK;
  const log = options.logger ?? loggerFor("search");

  const seen = new Set<string>();
  for (const indexer of indexers) {
    if (seen.has(indexer.id)) {
      // A duplicated id would make "3 of 5 indexers" a lie, so it is refused
      // before any request is made.
      throw new TypeError(`indexer id ${indexer.id} appears twice in one search`);
    }
    seen.add(indexer.id);
  }

  if (indexers.length === 0) {
    return { candidates: [], outcomes: [], deadlineExceeded: false };
  }

  const startedAt = clock.now();
  let deadlineExceeded = false;
  let fireDeadline: () => void = () => undefined;
  const deadline = new Promise<CutShort>((resolve) => {
    fireDeadline = () => {
      deadlineExceeded = true;
      resolve({ kind: "deadline" });
    };
  });
  const deadlineTimer = clock.setTimeout(() => fireDeadline(), deadlineMs);

  const copies: IndexerCopy[] = [];
  const outcomes: IndexerSearchOutcome[] = [];

  const queryOne = async (indexer: Indexer): Promise<void> => {
    const beganAt = clock.now();
    // The race stops us waiting; the abort releases the adapter's socket.
    const abort = new AbortController();
    let timer: unknown;
    let cutShort = false;
    const expired = new Promise<CutShort>((resolve) => {
      timer = clock.setTimeout(() => resolve({ kind: "timeout" }), perIndexerTimeoutMs);
    });

    try {
      const answer = await Promise.race([
        indexer
          .search(request, { signal: abort.signal })
          .then((releases): CompletedAnswer => ({ kind: "releases", releases })),
        expired,
        deadline,
      ]);
      const durationMs = clock.now() - beganAt;

      if (answer.kind === "releases") {
        const accepted = answer.releases.slice(0, maxReleasesPerIndexer);
        const dropped = answer.releases.length - accepted.length;
        for (const release of accepted) copies.push({ indexer, release });
        if (dropped > 0) {
          // Named at the source: an indexer answering with more than a search
          // will merge is a bug in that adapter or a paging mistake, and the
          // merge it would otherwise feed parses every title it is given.
          log.warn("indexer returned more releases than one search merges", {
            indexerId: indexer.id,
            indexerName: indexer.name,
            returned: answer.releases.length,
            accepted: accepted.length,
            cap: maxReleasesPerIndexer,
          });
        }
        outcomes.push({
          indexerId: indexer.id,
          indexerName: indexer.name,
          status: "ok",
          // The adapter's whole answer, including what the cap below drops: an
          // outcome row must not read as "this indexer had a hundred releases"
          // when it answered with ten thousand and ninety-nine were cut.
          releaseCount: answer.releases.length,
          ...(dropped > 0 ? { droppedCount: dropped } : { droppedCount: null }),
          durationMs,
          errorKind: null,
          error: null,
        });
        return;
      }

      cutShort = true;
      outcomes.push({
        indexerId: indexer.id,
        indexerName: indexer.name,
        status: "timeout",
        releaseCount: 0,
        droppedCount: null,
        durationMs,
        errorKind: null,
        error:
          answer.kind === "deadline"
            ? `the search deadline of ${deadlineMs} ms passed first`
            : `no answer within ${perIndexerTimeoutMs} ms`,
      });
    } catch (failure) {
      const errorKind = IndexerError.is(failure) ? failure.kind : null;
      // An indexer that failed is a line in the log, not only a field in a
      // response a person may never open: `too-large`, `rate-limited` and an
      // `invalid-response` are the three that explain a missing result later.
      // An unsupported mode is a declaration, not a fault, so it stays debug.
      const message = describeFailure(failure);
      if (errorKind === "unsupported") {
        log.debug("indexer mode unsupported", { indexerId: indexer.id, kind: errorKind });
      } else {
        log.warn("indexer search failed", {
          indexerId: indexer.id,
          kind: errorKind,
          message,
        });
      }
      outcomes.push({
        indexerId: indexer.id,
        indexerName: indexer.name,
        // A mode the indexer declares it does not have is a refusal, not a fault.
        status: errorKind === "unsupported" ? "refused" : "failed",
        releaseCount: 0,
        droppedCount: null,
        durationMs: clock.now() - beganAt,
        errorKind,
        error: message,
      });
    } finally {
      clock.clearTimeout(timer);
      // The adapter's rejection is consumed by the settled race; aborting here
      // is what stops it holding a socket for its own timeout.
      if (cutShort) abort.abort();
    }
  };

  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= indexers.length) return;

      const indexer = indexers[index];
      if (indexer === undefined) return;
      if (deadlineExceeded) {
        outcomes.push({
          indexerId: indexer.id,
          indexerName: indexer.name,
          status: "timeout",
          releaseCount: 0,
          droppedCount: null,
          durationMs: clock.now() - startedAt,
          errorKind: null,
          error: `the search deadline of ${deadlineMs} ms passed before this indexer was queried`,
        });
        continue;
      }

      await queryOne(indexer);
    }
  };

  const workers: Promise<void>[] = [];
  for (let index = 0; index < Math.min(concurrency, indexers.length); index += 1) {
    workers.push(worker());
  }

  try {
    await Promise.all(workers);
  } finally {
    clock.clearTimeout(deadlineTimer);
  }

  const sorted = [...outcomes].sort((left, right) =>
    left.indexerId < right.indexerId ? -1 : left.indexerId > right.indexerId ? 1 : 0,
  );
  // One line per indexer, never one per release: a search is a summary event,
  // and a release is only interesting once the decision engine sees it.
  for (const outcome of sorted) {
    const context = outcomeContext(outcome);
    if (outcome.status === "ok" || outcome.status === "refused") {
      log.info("indexer search finished", context);
    } else {
      log.warn("indexer search finished", context);
    }
  }

  return { candidates: mergeCandidates(copies), outcomes: sorted, deadlineExceeded };
}
