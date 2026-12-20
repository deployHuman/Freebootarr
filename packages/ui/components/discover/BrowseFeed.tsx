"use client";

/**
 * The discover feed: shelves, search and genre pages paged through the
 * `/api/discover` routes, plus the poster tile shapes they map to.
 */

import { useEffect, useRef, useState } from "react";
import { api, errorText } from "../../lib/api";
import { DISCOVER_CARD_STATE } from "../../lib/discoverStates";
import type {
  DiscoverBrowseResponse,
  DiscoverCardView,
  MediaType,
  MusicRecommendation,
  MusicRecommendationFeed,
} from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { coverImage, type MediaTile } from "../media-collection/MediaCollection";

export type BrowseTile = MediaTile & (
  | { kind: "screen"; card: DiscoverCardView }
  | { kind: "music"; pick: MusicRecommendation }
);

export interface PagedFeed {
  readonly key: string;
  readonly cards: readonly DiscoverCardView[];
  readonly page: number;
  readonly totalPages: number;
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
  readonly moreError: string | null;
}

export const EMPTY_FEED: PagedFeed = {
  key: "",
  cards: [],
  page: 1,
  totalPages: 1,
  hasMore: false,
  loading: false,
  loadingMore: false,
  error: null,
  moreError: null,
};

export function screenTile(card: DiscoverCardView): BrowseTile {
  return {
    id: card.catalogKey,
    title: card.title,
    media: card.mediaType,
    image: card.posterPath ? `https://image.tmdb.org/t/p/w342${card.posterPath}` : null,
    description: [card.year, ...card.genres.slice(0, 2), card.wantedStatus?.summary]
      .filter(Boolean)
      .join(" · "),
    badge: card.state === DISCOVER_CARD_STATE.wanted ? { label: "Wanted", tone: "approved" } : undefined,
    kind: "screen",
    card,
  };
}

export function musicTile(pick: MusicRecommendation): BrowseTile {
  return {
    id: pick.catalogKey,
    title: pick.title,
    media: "music",
    image: coverImage(pick.coverId),
    description: "From your discovery sources",
    kind: "music",
    pick,
  };
}

/** Feed state for one media type, with debounced search and page loading. */
export function useBrowseFeed({
  media,
  query,
  genre,
}: {
  media: MediaType;
  query: string;
  genre: number | null;
}) {
  const [shelfId, setShelfId] = useState("");
  const [feed, setFeed] = useState<PagedFeed>(EMPTY_FEED);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const loadMoreRef = useRef<() => void>(() => {});
  const fetchingRef = useRef(false);
  const term = useDebouncedValue(query.trim(), 300);
  const mediaQuery = `media=${media}${genre === null ? "" : `&genre=${genre}`}`;
  const shelves = useApi<DiscoverBrowseResponse>(media === "music" ? null : `/api/discover?${mediaQuery}`);
  const music = useApi<MusicRecommendationFeed>(media === "music" ? "/api/discover/music" : null);
  const shelfList = shelves.data?.shelves ?? [];
  const shelf = shelfList.find((entry) => entry.id === shelfId) ?? shelfList[0];
  const activeShelfId = shelf?.id ?? "";
  const genreName = shelves.data?.genres.find((entry) => entry.id === genre)?.name ?? null;
  const feedKey = media === "music"
    ? "music"
    : term !== ""
      ? `search|${media}|${term}|${genre ?? ""}`
      : genre !== null
        ? `shelf|${media}|${activeShelfId}|${genre}`
        : `overview|${media}|${activeShelfId}`;
  const overviewSeed: PagedFeed | null =
    media !== "music" && term === "" && genre === null && shelf !== undefined
      ? {
          key: feedKey,
          cards: shelf.cards,
          page: shelf.page ?? 1,
          totalPages: shelf.totalPages ?? 1,
          hasMore: shelf.hasMore ?? false,
          loading: false,
          loadingMore: false,
          error: null,
          moreError: null,
        }
      : null;
  const currentFeed: PagedFeed = feed.key === feedKey
    ? feed
    : overviewSeed ?? { ...EMPTY_FEED, key: feedKey, loading: media !== "music" };
  const isSearching = media !== "music" && query.trim() !== term;
  const defaultMode = shelves.data?.tvWantDefault ?? "latest";
  const provider = shelves.data?.provider;

  useEffect(() => {
    if (media === "music" || term !== "" || genre !== null) return;
    if (shelves.data === null) return;
    const selectedShelf = shelves.data.shelves.find((entry) => entry.id === shelfId) ?? shelves.data.shelves[0];
    if (selectedShelf === undefined) {
      setFeed({ ...EMPTY_FEED, key: feedKey });
      return;
    }
    setFeed({
      key: feedKey,
      cards: selectedShelf.cards,
      page: selectedShelf.page ?? 1,
      totalPages: selectedShelf.totalPages ?? 1,
      hasMore: selectedShelf.hasMore ?? false,
      loading: false,
      loadingMore: false,
      error: null,
      moreError: null,
    });
  }, [media, term, genre, shelfId, shelves.data, feedKey]);

  useEffect(() => {
    if (media === "music" || term === "") return;
    let cancelled = false;
    const key = feedKey;
    setFeed({ ...EMPTY_FEED, key, loading: true });
    const url = `/api/discover/search?${mediaQuery}&q=${encodeURIComponent(term)}&page=1`;
    api<{ cards: DiscoverCardView[]; page: number; totalPages: number; hasMore: boolean }>(url)
      .then((response) => {
        if (cancelled) return;
        setFeed({
          key,
          cards: response.cards,
          page: response.page,
          totalPages: response.totalPages,
          hasMore: response.hasMore,
          loading: false,
          loadingMore: false,
          error: null,
          moreError: null,
        });
      })
      .catch((failure) => {
        if (cancelled) return;
        setFeed({
          ...EMPTY_FEED,
          key,
          error: errorText(failure),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [media, term, genre, mediaQuery, feedKey]);

  useEffect(() => {
    if (media === "music" || term !== "" || genre === null || activeShelfId === "") return;
    let cancelled = false;
    const key = feedKey;
    setFeed({ ...EMPTY_FEED, key, loading: true });
    const url =
      `/api/discover/shelf?media=${media}&genre=${genre}` +
      `&shelf=${encodeURIComponent(activeShelfId)}&page=1`;
    api<{ cards: DiscoverCardView[]; page: number; totalPages: number; hasMore: boolean }>(url)
      .then((response) => {
        if (cancelled) return;
        setFeed({
          key,
          cards: response.cards,
          page: response.page,
          totalPages: response.totalPages,
          hasMore: response.hasMore,
          loading: false,
          loadingMore: false,
          error: null,
          moreError: null,
        });
      })
      .catch((failure) => {
        if (cancelled) return;
        setFeed({
          ...EMPTY_FEED,
          key,
          error: errorText(failure),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [media, term, genre, activeShelfId, feedKey]);

  const loadMore = (): void => {
    const feedNow = currentFeed;
    if (
      media === "music" ||
      feedNow.loading ||
      feedNow.loadingMore ||
      !feedNow.hasMore ||
      fetchingRef.current
    ) {
      return;
    }
    if (term === "" && activeShelfId === "") return;
    fetchingRef.current = true;
    const key = feedNow.key;
    const nextPage = feedNow.page + 1;
    setFeed((previous) =>
      previous.key === key ? { ...previous, loadingMore: true, moreError: null } : previous,
    );
    const url = term !== ""
      ? `/api/discover/search?${mediaQuery}&q=${encodeURIComponent(term)}&page=${nextPage}`
      : `/api/discover/shelf?media=${media}${genre === null ? "" : `&genre=${genre}`}` +
        `&shelf=${encodeURIComponent(activeShelfId)}&page=${nextPage}`;
    api<{ cards: DiscoverCardView[]; page: number; totalPages: number; hasMore: boolean }>(url)
      .then((response) => {
        setFeed((previous) => {
          if (previous.key !== key) return previous;
          const seen = new Set(previous.cards.map((card) => card.catalogKey));
          return {
            ...previous,
            cards: [
              ...previous.cards,
              ...response.cards.filter((card) => !seen.has(card.catalogKey)),
            ],
            page: response.page,
            totalPages: response.totalPages,
            hasMore: response.hasMore,
            loadingMore: false,
            moreError: null,
          };
        });
      })
      .catch((failure) => {
        setFeed((previous) =>
          previous.key === key
            ? { ...previous, loadingMore: false, moreError: errorText(failure) }
            : previous,
        );
      })
      .finally(() => {
        fetchingRef.current = false;
      });
  };
  loadMoreRef.current = loadMore;

  useEffect(() => {
    const node = moreRef.current;
    if (
      node === null ||
      media === "music" ||
      !currentFeed.hasMore ||
      currentFeed.loading ||
      currentFeed.loadingMore ||
      currentFeed.moreError !== null ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    media,
    currentFeed.key,
    currentFeed.hasMore,
    currentFeed.loading,
    currentFeed.loadingMore,
    currentFeed.moreError,
  ]);

  return {
    shelfId,
    setShelfId,
    term,
    shelves,
    music,
    shelfList,
    shelf,
    activeShelfId,
    genreName,
    currentFeed,
    isSearching,
    defaultMode,
    provider,
    moreRef,
    loadMore,
  };
}
