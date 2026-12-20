"use client";

/**
 * The catalog as a cursor, not a page.
 *
 * The route is offset-paged; the poster wall is one growing list. Each request
 * appends a batch, and the cursor advances by the page the server reports —
 * not the one requested — so a server ceiling below the batch still walks the
 * list once.
 *
 * A reload keeps the rows on screen and re-reads the same number of titles, so
 * applying a policy never scrolls the wall back to the top.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText, isUnauthorized } from "./api";
import type { CatalogTitleRow, LibraryCatalogResponse } from "./types";

/** One screenful and a bit: painting 100 cards stays fast on a large library. */
export const CATALOG_BATCH = 100;

type CatalogCounts = LibraryCatalogResponse["counts"];
type CatalogPage = LibraryCatalogResponse["page"];

interface FeedState {
  readonly base: string;
  readonly titles: readonly CatalogTitleRow[];
  readonly counts: CatalogCounts | null;
  readonly nextOffset: number;
  readonly loaded: boolean;
  readonly exhausted: boolean;
  readonly busy: boolean;
  readonly moreBusy: boolean;
  readonly error: string | null;
  readonly moreError: string | null;
}

type RunKind = "first" | "more" | "reload";

export interface CatalogFeed {
  readonly titles: readonly CatalogTitleRow[];
  readonly counts: CatalogCounts | null;
  /** A first page or a reload is in flight; rows may still be on screen. */
  readonly busy: boolean;
  /** At least one page for this query has been applied. */
  readonly loaded: boolean;
  readonly exhausted: boolean;
  readonly error: string | null;
  readonly moreError: string | null;
  readonly moreBusy: boolean;
  readonly loadMore: () => void;
  readonly refresh: () => void;
}

function initialFeed(base: string): FeedState {
  return {
    base,
    titles: [],
    counts: null,
    nextOffset: 0,
    loaded: false,
    exhausted: false,
    // The effect below starts the first request; the pre-effect paint must not
    // claim the list is empty.
    busy: true,
    moreBusy: false,
    error: null,
    moreError: null,
  };
}

function pageUrl(base: string, limit: number, offset: number): string {
  return `${base}${base.includes("?") ? "&" : "?"}limit=${limit}&offset=${offset}`;
}

/**
 * Keep a key once. Offset paging against a catalog that changes between
 * requests can re-serve a title; the wall shows each card exactly once.
 */
function appendFresh(
  existing: readonly CatalogTitleRow[],
  incoming: readonly CatalogTitleRow[],
): CatalogTitleRow[] {
  const seen = new Set(existing.map((title) => title.catalogKey));
  const fresh: CatalogTitleRow[] = [];
  for (const title of incoming) {
    if (seen.has(title.catalogKey)) continue;
    seen.add(title.catalogKey);
    fresh.push(title);
  }
  return [...existing, ...fresh];
}

export function useCatalogFeed(base: string): CatalogFeed {
  const [state, setState] = useState<FeedState>(() => initialFeed(base));
  // Read by callbacks that must see what the last commit produced.
  const latest = useRef(state);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    latest.current = state;
  }, [state]);

  const run = useCallback(
    (kind: RunKind, offset: number, wanted: number) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;

      setState((previous) =>
        kind === "first" && previous.base !== base
          ? initialFeed(base)
          : {
              ...previous,
              busy: kind !== "more",
              moreBusy: kind === "more",
              error: kind === "more" ? previous.error : null,
              moreError: null,
            },
      );

      void (async () => {
        const restored: CatalogTitleRow[] = [];
        let page: CatalogPage | null = null;
        let counts: CatalogCounts | null = null;
        let cursor = offset;
        for (;;) {
          const limit = kind === "more" ? CATALOG_BATCH : Math.max(wanted, CATALOG_BATCH);
          const response = await api<LibraryCatalogResponse>(
            pageUrl(base, limit, cursor),
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          restored.push(...response.titles);
          page = response.page;
          counts = response.counts;
          cursor = page.offset + page.returned;
          // A first load and a load-more are one request each; only a reload
          // walks as many batches as it takes to put the same rows back.
          if (kind !== "reload" || page.returned < page.limit || restored.length >= wanted) break;
        }
        if (page === null || counts === null) return;
        if (inFlight.current === controller) inFlight.current = null;

        const titles = restored;
        const finalPage = page;
        const finalCounts = counts;
        setState((previous) => {
          if (previous.base !== base) return previous;
          return {
            ...previous,
            titles: kind === "more" ? appendFresh(previous.titles, titles) : titles,
            counts: finalCounts,
            nextOffset: cursor,
            loaded: true,
            exhausted: finalPage.returned < finalPage.limit,
            busy: false,
            moreBusy: false,
            error: null,
            moreError: null,
          };
        });
      })().catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (inFlight.current === controller) inFlight.current = null;
        // A 401 raises the token gate; it is not a catalog failure to explain.
        const message = isUnauthorized(failure) ? null : errorText(failure);
        setState((previous) => {
          if (previous.base !== base) return previous;
          return {
            ...previous,
            busy: false,
            moreBusy: false,
            error: kind === "more" ? previous.error : message,
            moreError: kind === "more" ? message : previous.moreError,
          };
        });
      });
    },
    [base],
  );

  // A different query starts from a clean wall. `run` changes exactly when the
  // base does, so this is also the first request on mount.
  useEffect(() => {
    run("first", 0, CATALOG_BATCH);
  }, [run]);

  // Leaving the page must not leave a request writing into a dead component.
  useEffect(() => () => inFlight.current?.abort(), []);

  const loadMore = useCallback(() => {
    const snapshot = latest.current;
    if (
      inFlight.current !== null ||
      snapshot.base !== base ||
      !snapshot.loaded ||
      snapshot.busy ||
      snapshot.moreBusy ||
      snapshot.exhausted
    ) {
      return;
    }
    run("more", snapshot.nextOffset, CATALOG_BATCH);
  }, [base, run]);

  const refresh = useCallback(() => {
    const snapshot = latest.current;
    const wanted =
      snapshot.base === base
        ? Math.max(snapshot.titles.length, CATALOG_BATCH)
        : CATALOG_BATCH;
    run("reload", 0, wanted);
  }, [base, run]);

  // This render only trusts state that belongs to its own query.
  const current = state.base === base ? state : initialFeed(base);
  return {
    titles: current.titles,
    counts: current.counts,
    busy: current.busy,
    loaded: current.loaded,
    exhausted: current.exhausted,
    error: current.error,
    moreError: current.moreError,
    moreBusy: current.moreBusy,
    loadMore,
    refresh,
  };
}
