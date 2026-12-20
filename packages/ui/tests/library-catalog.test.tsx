import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import LibraryPage from "../app/library/page";
import { CATALOG_BATCH } from "../lib/useCatalogFeed";
import type {
  CatalogTitleRow,
  LibraryRow,
  LibraryMetadataCandidateView,
} from "../lib/types";
import {
  assertNoForbiddenText,
  deferred,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  window.history.replaceState(null, "", "/");
});

const MATRIX: CatalogTitleRow = {
  catalogKey: "movie:movie:tmdb:603",
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "tmdb:603",
  name: "The Matrix",
  sortName: "Matrix",
  year: 1999,
  overview: "A hacker learns the world is a simulation.",
  status: "owned",
  tracking: "owned",
  favourite: false,
  priority: 0,
  fileCount: 1,
  totalBytes: 8_000_000_000,
  qualityLabels: ["bluray-1080p"],
  wantedCount: 0,
  poster: { kind: "provider", provider: "tmdb", id: "603", size: "w342" },
  backdrop: null,
  metadataState: "online",
  lastAddedAt: "2026-12-10T10:00:00.000Z",
};

const ABBEY: CatalogTitleRow = {
  catalogKey: "music:release-group:rg-abbey",
  mediaType: "music",
  subjectKind: "release-group",
  subjectId: "rg-abbey",
  name: "Abbey Road",
  sortName: "Abbey Road",
  year: 1969,
  overview: null,
  status: "wanted",
  tracking: "all",
  favourite: true,
  priority: 2,
  fileCount: 0,
  totalBytes: 0,
  qualityLabels: [],
  wantedCount: 2,
  poster: null,
  backdrop: null,
  metadataState: "review",
  lastAddedAt: null,
};

const FILE_ROW: LibraryRow = {
  id: 9,
  recordedAt: "2026-12-10T10:00:00.000Z",
  decidedAt: null,
  decisionId: null,
  origin: "adopted",
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "tmdb:603",
  subjectName: "The Matrix",
  path: "/library/movies/The Matrix (1999)/The Matrix.mkv",
  sizeBytes: 8_000_000_000,
  placedHow: "adopted",
  quality: { raterId: "movie-quality", raterVersion: 1, rank: 8, label: "bluray-1080p" },
  components: null,
  revision: null,
  updatedAt: null,
};

const CANDIDATE: LibraryMetadataCandidateView = {
  id: 12,
  catalogKey: "movie:movie:tmdb:603",
  subjectName: "The Matrix",
  mediaType: "movie",
  provider: "tmdb",
  providerId: "603",
  kind: "movie",
  name: "The Matrix",
  originalTitle: "The Matrix",
  overview: "A hacker learns the truth.",
  posterPath: "/matrix.jpg",
  year: 1999,
  score: 0.97,
  source: "online",
  state: "pending",
  evidence: { title: "The Matrix", year: 1999 },
  createdAt: "2026-12-10T09:00:00.000Z",
};

const FEATURES = {
  counts: { ready: 1, partial: 0, planned: 0 },
  features: [],
  limits: { defaultLimit: 50, maxLimit: 100 },
};

function catalogBody(titles: CatalogTitleRow[], counts?: Record<string, number>) {
  return {
    titles,
    page: { limit: 50, offset: 0, returned: titles.length },
    counts: counts ?? {
      titles: titles.length,
      owned: titles.filter((title) => title.status === "owned").length,
      partial: titles.filter((title) => title.status === "partial").length,
      wanted: titles.filter((title) => title.status === "wanted").length,
      missing: titles.filter((title) => title.status === "missing").length,
      never: titles.filter((title) => title.status === "never").length,
    },
  };
}

const EMPTY_ARTWORK_CACHE = {
  cache: {
    dir: "/state/artwork",
    enabled: true,
    writable: true,
    images: 0,
    bytes: 0,
    oldestFetchedAt: null,
    newestFetchedAt: null,
    totalBytes: 0,
    freeBytes: 1024 * 1024 * 1024,
    maxTotalBytes: 4096 * 1024 * 1024,
    retentionDays: 365,
    maxPerRun: 200,
  },
};

const EMPTY_MUSIC_ENRICH_QUEUE = {
  rows: [],
  counts: { pending: 0, running: 0, review: 0, done: 0, failed: 0, skipped: 0 },
  albums: 0,
  untracked: 0,
  writeTags: false,
  writeMetadata: false,
};

/** The shell's own reads, answered the same way on every page. */
function shell(call: FetchCall): Response | null {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/media") return json({ enabled: ["music", "movie", "tv"] });
  if (call.url.startsWith("/api/features")) return json(FEATURES);
  if (call.url === "/api/artwork/cache") return json(EMPTY_ARTWORK_CACHE);
  if (
    call.method === "GET" &&
    (call.url === "/api/library/music/enrich" || call.url.startsWith("/api/library/music/enrich?"))
  ) {
    return json(EMPTY_MUSIC_ENRICH_QUEUE);
  }
  return null;
}

function route(
  library: (call: FetchCall) => Response | Promise<Response> | null,
): (call: FetchCall) => Response | Promise<Response> {
  return (call) => {
    const answer = library(call);
    if (answer !== null) return answer;
    const shared = shell(call);
    if (shared !== null) return shared;
    return json({ error: { message: `unexpected ${call.method} ${call.url}` } }, 404);
  };
}

function catalogCalls(): URLSearchParams[] {
  return (stub?.calls ?? [])
    .filter((call) => call.url.startsWith("/api/library/catalog?"))
    .map((call) => new URL(call.url, "http://ui.test").searchParams);
}

function lastCatalogCall(): URLSearchParams {
  const calls = catalogCalls();
  const last = calls[calls.length - 1];
  assert.ok(last, "the page asked for the catalog");
  return last;
}

test("Collection shares artwork cards and defaults to titles with files", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX, ABBEY]));
    return null;
  }));

  const { container } = render(<LibraryPage />);

  const matrix = await screen.findByRole("button", { name: "Open The Matrix" });
  const album = screen.getByRole("button", { name: "Open Abbey Road" });

  assert.match(matrix.textContent ?? "", /The Matrix/);
  assert.match(matrix.textContent ?? "", /Movie · 1999/);
  assert.match(matrix.textContent ?? "", /1 file/);
  assert.match(matrix.textContent ?? "", /Owned/);

  assert.match(album.textContent ?? "", /Abbey Road/);
  assert.match(album.textContent ?? "", /2 wanted/);
  assert.match(album.textContent ?? "", /wanted/);

  // Provider art goes through the artwork route, keyed by the catalog key.
  assert.ok(
    container.querySelector('img[src="/api/artwork/movie%3Amovie%3Atmdb%3A603/poster"]'),
    "the movie poster is fetched from the artwork route",
  );
  // A title without art keeps its card: initials, not a broken image.
  assert.equal(container.querySelectorAll("img").length, 1);
  assert.match(album.textContent ?? "", /AR/);
  assert.match(album.textContent ?? "", /Favourite/);
  assert.equal(lastCatalogCall().get("withFiles"), "true");
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  assert.equal(screen.getByRole("button", { name: "List" }).getAttribute("aria-pressed"), "true");
  assert.ok(screen.getByRole("button", { name: "Open The Matrix" }));
  assertNoForbiddenText();
});

test("filters, search and sort ask the server for the first batch of a narrowed wall", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) {
      const params = new URL(call.url, "http://ui.test").searchParams;
      return json(catalogBody(params.get("mediaType") === "movie" ? [MATRIX] : [MATRIX, ABBEY]));
    }
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });

  // The wall pages itself: no page-size menu, and the first request is one batch.
  assert.equal(screen.queryByRole("combobox", { name: "Page size" }), null);
  assert.equal(lastCatalogCall().get("limit"), String(CATALOG_BATCH));
  assert.equal(lastCatalogCall().get("offset"), "0");

  const media = within(screen.getByRole("group", { name: "Library media" }));
  assert.ok(media.getByRole("button", { name: "All media", pressed: true }));
  assert.equal(lastCatalogCall().has("mediaType"), false);
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Abbey Road" }));
  assert.ok(screen.getByText("1 selected"));
  fireEvent.click(media.getByRole("button", { name: "Movies", pressed: false }));
  assert.ok(media.getByRole("button", { name: "Movies", pressed: true }));
  assert.ok(screen.getByText("0 selected"));
  await waitFor(() => {
    assert.equal(lastCatalogCall().get("mediaType"), "movie");
    assert.equal(screen.queryByRole("button", { name: "Open Abbey Road" }), null);
  });

  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "missing" } });
  await waitFor(() => assert.equal(lastCatalogCall().get("status"), "missing"));
  fireEvent.click(screen.getByRole("checkbox", { name: "Include titles without local files" }));
  await waitFor(() => assert.equal(lastCatalogCall().has("withFiles"), false));

  const search = screen.getByRole("searchbox", { name: /Search/ });
  fireEvent.change(search, { target: { value: "matrix" } });
  await waitFor(() => assert.equal(lastCatalogCall().get("q"), "matrix"));

  fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "title" } });
  await waitFor(() => assert.equal(lastCatalogCall().get("sort"), "title"));

  // Every filter restarts the feed, so a narrowed wall starts at its first row.
  assert.equal(lastCatalogCall().get("offset"), "0");
});

test("the wall appends the next batch instead of swapping pages", async () => {
  const FIGHT_CLUB: CatalogTitleRow = {
    ...MATRIX,
    catalogKey: "movie:movie:tmdb:550",
    subjectId: "tmdb:550",
    name: "Fight Club",
  };
  const counts = { titles: 3, owned: 3, partial: 0, wanted: 0, missing: 0, never: 0 };

  stub = installFetch(route((call) => {
    if (!call.url.startsWith("/api/library/catalog?")) return null;
    const offset = Number(new URL(call.url, "http://ui.test").searchParams.get("offset"));
    if (offset === 0) {
      return json({ titles: [MATRIX, ABBEY], page: { limit: 2, offset: 0, returned: 2 }, counts });
    }
    // The route's ceiling is the page it reports, not the batch asked for.
    return json({ titles: [FIGHT_CLUB], page: { limit: 2, offset, returned: 1 }, counts });
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });
  assert.equal(screen.queryByRole("button", { name: "Open Fight Club" }), null);

  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  assert.ok(await screen.findByRole("button", { name: "Open Fight Club" }));

  // The first batch is still on the wall: this is an append, not a page swap.
  assert.ok(screen.getByRole("button", { name: "Open The Matrix" }));
  assert.ok(screen.getByRole("button", { name: "Open Abbey Road" }));
  assert.equal(screen.queryByRole("button", { name: "Load more" }), null);
  assert.match(document.body.textContent ?? "", /End of the list\./);

  // The cursor advanced by what the server returned, not by the requested batch.
  assert.deepEqual(catalogCalls().map((params) => params.get("offset")), ["0", "2"]);
});

test("the wall loads the next batch on its own when its foot comes into view", async () => {
  const FIGHT_CLUB: CatalogTitleRow = {
    ...MATRIX,
    catalogKey: "movie:movie:tmdb:550",
    subjectId: "tmdb:550",
    name: "Fight Club",
  };
  const counts = { titles: 3, owned: 3, partial: 0, wanted: 0, missing: 0, never: 0 };

  class FakeIntersectionObserver {
    static instances: FakeIntersectionObserver[] = [];
    readonly targets = new Set<Element>();
    private readonly callback: IntersectionObserverCallback;

    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback;
      FakeIntersectionObserver.instances.push(this);
    }

    observe(target: Element): void {
      this.targets.add(target);
    }

    unobserve(target: Element): void {
      this.targets.delete(target);
    }

    disconnect(): void {
      this.targets.clear();
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }

    intersect(): void {
      const entries = [...this.targets].map(
        (target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry,
      );
      this.callback(entries, this as unknown as IntersectionObserver);
    }
  }

  (globalThis as Record<string, unknown>).IntersectionObserver = FakeIntersectionObserver;
  try {
    stub = installFetch(route((call) => {
      if (!call.url.startsWith("/api/library/catalog?")) return null;
      const offset = Number(new URL(call.url, "http://ui.test").searchParams.get("offset"));
      if (offset === 0) {
        return json({ titles: [MATRIX, ABBEY], page: { limit: 2, offset: 0, returned: 2 }, counts });
      }
      return json({ titles: [FIGHT_CLUB], page: { limit: 2, offset, returned: 1 }, counts });
    }));

    render(<LibraryPage />);
    await screen.findByRole("button", { name: "Open The Matrix" });

    const sentinel = screen.getByRole("button", { name: "Load more" });
    const observer = FakeIntersectionObserver.instances.find((instance) =>
      instance.targets.has(sentinel),
    );
    assert.ok(observer, "the foot of the wall is observed");
    act(() => observer.intersect());

    assert.ok(await screen.findByRole("button", { name: "Open Fight Club" }));
  } finally {
    delete (globalThis as Record<string, unknown>).IntersectionObserver;
  }
});

test("an empty catalog invites a scan; a filter that matches nothing offers to clear", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) {
      return json(catalogBody([], { titles: 0, owned: 0, partial: 0, wanted: 0, missing: 0, never: 0 }));
    }
    return null;
  }));

  render(<LibraryPage />);

  assert.ok(await screen.findByRole("button", { name: "Scan your library" }));
  assert.ok(screen.getByText("No local titles yet"));

  cleanup();
  stub.restore();

  // The library knows titles; this filtered page has none.
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) {
      return json(catalogBody([], { titles: 5, owned: 2, partial: 0, wanted: 3, missing: 0, never: 0 }));
    }
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.change(await screen.findByRole("searchbox", { name: "Search your library" }), { target: { value: "missing" } });
  assert.ok(await screen.findByText("Nothing matches"));
  const clear = screen.getByRole("button", { name: "Clear filters" });
  fireEvent.click(clear);
  await waitFor(() => assert.equal(lastCatalogCall().get("status"), null));
});

test("a title page shows its files, tracking, and the scoped match-review action", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [FILE_ROW], candidates: [CANDIDATE] });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX, ABBEY]));
    if (call.url.startsWith("/api/library/review?")) return json({
      candidates: [CANDIDATE], page: { limit: 50, offset: 0, returned: 1 },
    });
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));

  assert.ok(await screen.findByRole("heading", { name: "The Matrix" }));
  assert.ok(await screen.findByText("A hacker learns the world is a simulation."));
  assert.ok(screen.getByRole("button", { name: "The Matrix.mkv" }));
  assert.match(document.body.textContent ?? "", /bluray-1080p/);
  assert.match(document.body.textContent ?? "", /7\.5 GB/);
  assert.match(document.body.textContent ?? "", /From scan/);
  assert.equal(document.body.textContent?.includes("Library details"), false);

  assert.ok(screen.getByRole("combobox", { name: "Tracking" }));
  assert.ok(screen.getByRole("checkbox", { name: "Favourite" }));

  fireEvent.click(screen.getByRole("button", { name: "Fix match" }));
  await waitFor(() => assert.equal(screen.queryByRole("heading", { name: "The Matrix" }), null));
  assert.ok(await screen.findByRole("button", { name: "Use this match" }));
  assert.equal(new URLSearchParams(window.location.search).get("match"), MATRIX.catalogKey);
});

test("a file row expands its details inline and closes on the same row", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [FILE_ROW], candidates: [] });
    }
    if (call.url === "/api/library/9") return json({ entry: FILE_ROW });
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));
  const file = await screen.findByRole("button", { name: "The Matrix.mkv" });
  assert.equal(file.getAttribute("aria-expanded"), "false");
  assert.equal(screen.queryByRole("button", { name: "Back to title" }), null);

  fireEvent.click(file);
  assert.ok(await screen.findByText("Where it is and why it was placed"));
  assert.equal(file.getAttribute("aria-expanded"), "true");
  assert.equal(screen.queryByRole("button", { name: "Back to title" }), null);

  fireEvent.click(file);
  await waitFor(() => assert.equal(screen.queryByText("Where it is and why it was placed"), null));
  assert.equal(file.getAttribute("aria-expanded"), "false");
});

test("a title page renders cached rich metadata, cast photos and extra artwork", async () => {
  const RICH_MATRIX: CatalogTitleRow = {
    ...MATRIX,
    backdrop: { kind: "provider", provider: "tmdb", id: "603", size: "w1280" },
  };
  const metadata = {
    state: "online",
    fetchedAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
    provider: "tmdb",
    providerId: "603",
    localNfoPath: null,
    originalTitle: "The Matrix",
    runtimeMinutes: 136,
    rating: { value: 8.2, votes: 24000 },
    genres: ["Action", "Science Fiction"],
    tagline: "Welcome to the Real World.",
    certification: "R",
    releaseDate: "1999-03-31",
    endDate: null,
    status: "Released",
    homepage: "https://www.warnerbros.com/movies/matrix",
    countries: ["United States of America"],
    studios: ["Warner Bros."],
    directors: ["Lana Wachowski", "Lilly Wachowski"],
    writers: ["Lana Wachowski"],
    creators: [],
    keywords: ["simulation"],
    cast: [{
      id: "2",
      name: "Keanu Reeves",
      character: "Neo",
      order: 0,
      profilePath: "/keanu.jpg",
    }],
    seasons: [],
    collection: { id: "2344", name: "The Matrix Collection", overview: null },
    imdbId: "tt0133093",
    tmdbId: "603",
    tvdbId: null,
    artworkRefs: [
      { kind: "poster", provider: "tmdb", path: "/matrix.jpg", size: "original" },
      { kind: "backdrop", provider: "tmdb", path: "/matrix-backdrop.jpg", size: "original" },
      { kind: "backdrop", provider: "tmdb", path: "/extra-backdrop.jpg", size: "original" },
      { kind: "logo", provider: "tmdb", path: "/logo.png", size: "original" },
    ],
  };
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: RICH_MATRIX, files: [FILE_ROW], candidates: [], metadata });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([RICH_MATRIX]));
    return null;
  }));

  const { container } = render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));

  assert.ok(await screen.findByRole("heading", { name: "The Matrix" }));
  assert.equal(screen.queryByRole("dialog"), null);
  assert.ok(screen.getByText("Welcome to the Real World."));
  assert.ok(screen.getByText("2h 16m"));
  assert.ok(screen.getByText("8.2 / 10"));
  assert.ok(container.querySelector('img[src="/api/artwork/movie%3Amovie%3Atmdb%3A603/backdrop"]'));
  assert.ok(container.querySelector('img[src="/api/artwork/movie%3Amovie%3Atmdb%3A603/logo/0"]'));
  assert.ok(container.querySelector('img[src="https://image.tmdb.org/t/p/h632/keanu.jpg"]'));
  assert.ok(screen.getByText("Neo"));
  assert.match(document.body.textContent ?? "", /Lana Wachowski, Lilly Wachowski/);
  assert.match(document.body.textContent ?? "", /Warner Bros\./);
  assert.match(document.body.textContent ?? "", /Part of The Matrix Collection/);
  assert.equal(
    screen.getByRole("link", { name: "tt0133093" }).getAttribute("href"),
    "https://www.imdb.com/title/tt0133093/",
  );
  const firstBackdrop = screen.getByRole("button", { name: "Use backdrop 1 as the backdrop" });
  const secondBackdrop = screen.getByRole("button", { name: "Use backdrop 2 as the backdrop" });
  assert.equal(firstBackdrop.getAttribute("aria-pressed"), "true");
  assert.equal(secondBackdrop.getAttribute("aria-pressed"), "false");
  assert.ok(screen.getByRole("link", { name: "logo 1" }));
  fireEvent.click(secondBackdrop);
  assert.equal(secondBackdrop.getAttribute("aria-pressed"), "true");
});

test("a TV title page shows cached seasons with posters and episode counts", async () => {
  const SERIES: CatalogTitleRow = {
    ...MATRIX,
    catalogKey: "tv:series:tmdb:1399",
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tmdb:1399",
    name: "Game of Thrones",
    fileCount: 0,
    totalBytes: 0,
    qualityLabels: [],
  };
  const metadata = {
    state: "online",
    fetchedAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
    provider: "tmdb",
    providerId: "1399",
    localNfoPath: null,
    originalTitle: "Game of Thrones",
    runtimeMinutes: 54,
    rating: null,
    genres: ["Drama"],
    tagline: null,
    certification: "TV-MA",
    releaseDate: "2011-04-17",
    endDate: "2019-05-19",
    status: "Ended",
    homepage: null,
    countries: [],
    studios: ["HBO"],
    directors: [],
    writers: [],
    creators: ["David Benioff", "D. B. Weiss"],
    keywords: [],
    cast: [],
    seasons: [{
      seasonNumber: 1,
      name: "Season 1",
      overview: "Winter is coming.",
      airDate: "2011-04-17",
      episodeCount: 10,
      posterPath: "/s1.jpg",
    }],
    collection: null,
    imdbId: "tt0944947",
    tmdbId: "1399",
    tvdbId: "121361",
    artworkRefs: [],
  };
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/tv%3Aseries%3Atmdb%3A1399") {
      return json({ title: SERIES, files: [], candidates: [], metadata });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([SERIES]));
    return null;
  }));

  const { container } = render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open Game of Thrones" }));

  assert.ok(await screen.findByRole("heading", { name: "Game of Thrones" }));
  assert.ok(screen.getByRole("heading", { name: "Seasons" }));
  assert.ok(screen.getByText("Season 1"));
  assert.ok(screen.getByText("10 episodes · 2011-04-17"));
  assert.ok(screen.getByText("Winter is coming."));
  assert.ok(container.querySelector('img[src="https://image.tmdb.org/t/p/w342/s1.jpg"]'));
});

test("a movie's tracking options describe films, not seasons", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [FILE_ROW], candidates: [] });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));
  assert.ok(await screen.findByRole("heading", { name: "The Matrix" }));
  const tracking = await screen.findByRole("combobox", { name: "Tracking" });

  const labels = within(tracking)
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");
  assert.equal(labels.length, 3, "a film has no Forward option");
  assert.ok(
    labels.every((label) => !/season|episode|forward/i.test(label)),
    `movie options must not mention seasons, episodes or forward: ${labels.join(" | ")}`,
  );
  assert.ok(labels.some((label) => /^Wanted — search for a missing copy$/.test(label)));
  assert.match(
    document.body.textContent ?? "",
    /Wanted searches for a missing copy/,
  );
  assert.doesNotMatch(document.body.textContent ?? "", /aired seasons/);
});

test("saving a policy PATCHes the title and reports the server's answer", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [FILE_ROW], candidates: [] });
    }
    if (call.url === "/api/library/policy/movie%3Amovie%3Atmdb%3A603" && call.method === "PATCH") {
      return json({
        policy: {
          catalogKey: MATRIX.catalogKey,
          tracking: "all",
          favourite: false,
          priority: 0,
          origin: "manual",
          reason: null,
          updatedAt: "2026-12-11T12:00:00.000Z",
          updatedBy: "tester",
        },
        before: null,
      });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));

  assert.ok(await screen.findByRole("heading", { name: "The Matrix" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Tracking" }), {
    target: { value: "all" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => {
    const patch = (stub?.calls ?? []).find(
      (call) => call.method === "PATCH" && call.url === "/api/library/policy/movie%3Amovie%3Atmdb%3A603",
    );
    assert.ok(patch, "the policy route was not called");
    assert.deepEqual(patch.body, { tracking: "all", favourite: false });
  });
  assert.ok(await screen.findByText("Policy saved: tracking all."));
});

test("bulk policy applies to every checked title without restoring a selection cleared by a media switch", async () => {
  const musicPolicy = deferred<Response>();
  stub = installFetch(route((call) => {
    if (call.method === "PATCH" && call.url === "/api/library/policy/music%3Arelease-group%3Arg-abbey") {
      return musicPolicy.promise;
    }
    if (call.method === "PATCH" && call.url.startsWith("/api/library/policy/")) {
      return json({ policy: { catalogKey: "x", tracking: "all", favourite: false, priority: 0, origin: "manual", reason: null, updatedAt: "2026-12-11T12:00:00.000Z", updatedBy: "tester" }, before: null });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX, ABBEY]));
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });

  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select The Matrix" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Abbey Road" }));

  const bar = screen.getByRole("group", { name: "Bulk policy" });
  assert.match(bar.textContent ?? "", /2 selected/);
  const bulkSelect = within(bar).getByRole("combobox", { name: "Tracking" });
  assert.equal(
    within(bulkSelect).queryAllByRole("option").some((option) => /Forward/.test(option.textContent ?? "")),
    false,
    "a selection with a film offers no Forward option",
  );
  fireEvent.change(bulkSelect, { target: { value: "all" } });
  fireEvent.click(within(bar).getByRole("button", { name: "Apply to selected" }));

  await waitFor(() => {
    const patches = (stub?.calls ?? []).filter((call) => call.method === "PATCH");
    assert.equal(patches.length, 2);
    for (const patch of patches) {
      assert.deepEqual(patch.body, { tracking: "all", favourite: false });
    }
    assert.ok(patches.some((call) => call.url === "/api/library/policy/movie%3Amovie%3Atmdb%3A603"));
    assert.ok(patches.some((call) => call.url === "/api/library/policy/music%3Arelease-group%3Arg-abbey"));
  });

  const media = within(screen.getByRole("group", { name: "Library media" }));
  fireEvent.click(media.getByRole("button", { name: "Movies" }));
  musicPolicy.resolve(json({ error: { message: "Policy refused" } }, 409));
  assert.ok(await screen.findByText(/Applied tracking all to 1 title\./));
  assert.ok(screen.getByText(/1 title could not be updated/));
  assert.ok(within(bar).getByText("0 selected"));
  assertNoForbiddenText();
});

const MISSING_FILM: CatalogTitleRow = {
  ...MATRIX,
  catalogKey: "movie:movie:tmdb:550",
  subjectId: "tmdb:550",
  name: "Missing Film",
  sortName: "Missing Film",
  status: "missing",
  tracking: "owned",
  fileCount: 0,
  totalBytes: 0,
  qualityLabels: [],
  wantedCount: 0,
  year: 2000,
  poster: null,
  lastAddedAt: null,
};

const MISSING_SHOW: CatalogTitleRow = {
  ...MATRIX,
  catalogKey: "tv:series:tvdb:81189",
  mediaType: "tv",
  subjectKind: "series",
  subjectId: "tvdb:81189",
  name: "Missing Show",
  sortName: "Missing Show",
  status: "missing",
  tracking: "owned",
  fileCount: 0,
  totalBytes: 0,
  qualityLabels: [],
  wantedCount: 0,
  year: 2008,
  poster: null,
  lastAddedAt: null,
};

function policyResponse(body: unknown): Response {
  const update = body as { tracking?: string; favourite?: boolean };
  return json({
    policy: {
      catalogKey: "x",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "x",
      tracking: update.tracking ?? "owned",
      favourite: update.favourite ?? false,
      priority: 0,
      origin: "manual",
      reason: null,
      createdAt: "2026-12-11T12:00:00.000Z",
      updatedAt: "2026-12-11T12:00:00.000Z",
      updatedBy: "tester",
    },
    before: null,
  });
}

test("Library cards expose the title's next step and quick policy actions", async () => {
  const patches: FetchCall[] = [];
  stub = installFetch(route((call) => {
    if (call.method === "PATCH" && call.url.startsWith("/api/library/policy/")) {
      patches.push(call);
      return policyResponse(call.body);
    }
    if (call.url.startsWith("/api/library/catalog?")) {
      return json(catalogBody([MATRIX, ABBEY, MISSING_FILM, MISSING_SHOW]));
    }
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });

  const viewWanted = screen.getByRole("link", { name: "View Abbey Road in Wanted" });
  assert.equal(
    viewWanted.getAttribute("href"),
    "/discover?view=wanted&media=music&title=music%3Arelease-group%3Arg-abbey",
  );

  const heart = screen.getByRole("button", { name: "Favourite The Matrix" });
  assert.equal(heart.getAttribute("aria-pressed"), "false");
  fireEvent.click(heart);
  assert.ok(await screen.findByText("The Matrix is now a favourite."));
  await waitFor(() => assert.deepEqual(patches[0]?.body, { favourite: true }));

  fireEvent.click(screen.getByRole("button", { name: "Track Missing Film" }));
  assert.ok(await screen.findByText("Missing Film: tracking set to Wanted."));
  await waitFor(() => assert.deepEqual(patches[1]?.body, { tracking: "all" }));

  fireEvent.click(screen.getByRole("button", { name: "Follow Missing Show" }));
  assert.ok(await screen.findByText("Missing Show: tracking set to Forward."));
  await waitFor(() => assert.deepEqual(patches[2]?.body, { tracking: "future" }));

  fireEvent.click(screen.getByRole("button", { name: "More actions for Abbey Road" }));
  assert.ok(await screen.findByRole("menuitem", { name: "Fix match" }));
  assert.ok(
    screen.getByRole("menuitem", { name: "Wanted — search for a missing release (current)" }),
  );
  assertNoForbiddenText();
});

test("selection mode hides the card overlay actions", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });
  assert.ok(screen.getByRole("button", { name: "Favourite The Matrix" }));

  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  assert.equal(screen.queryByRole("button", { name: "Favourite The Matrix" }), null);

  fireEvent.click(screen.getByRole("button", { name: "Done selecting" }));
  assert.ok(await screen.findByRole("button", { name: "Favourite The Matrix" }));
});

test("a review-only title offers Fix match as its centre action", async () => {
  const reviewTitle: CatalogTitleRow = { ...MATRIX, metadataState: "review" };
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/review?")) {
      return json({ candidates: [CANDIDATE], page: { limit: 50, offset: 0, returned: 1 } });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([reviewTitle]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Fix match for The Matrix" }));

  assert.ok(await screen.findByRole("button", { name: "Use this match" }));
  assert.equal(new URLSearchParams(window.location.search).get("match"), MATRIX.catalogKey);
});

test("a refused policy route is reported, not presented as saved", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [FILE_ROW], candidates: [] });
    }
    if (call.method === "PATCH" && call.url.startsWith("/api/library/policy/")) {
      return json({ error: { message: "no such route" } }, 404);
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));
  assert.ok(await screen.findByRole("heading", { name: "The Matrix" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save changes" }));

  assert.ok(await screen.findByText(/isn't available on this server yet/));
  assert.equal((document.body.textContent ?? "").includes("Policy saved"), false);
});

test("Scan folders opens a separate panel without doing scan work on Collection", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/scans?limit=20") {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/settings") return json({ settings: [] });
    if (call.url.startsWith("/api/library/stats")) {
      return json({ stats: { total: 0, byMediaType: { music: 0, movie: 0, tv: 0 }, byQuality: [] } });
    }
    if (call.url.startsWith("/api/library?")) {
      return json({ entries: [], page: { limit: 50, offset: 0, returned: 0 } });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });
  assert.equal((stub?.calls ?? []).some((call) => call.url.startsWith("/api/library/scans")), false);
  fireEvent.click(screen.getByRole("button", { name: "Scan folders" }));
  assert.ok(await screen.findByText("Add existing files"));
  assert.equal(screen.queryByRole("button", { name: "Open The Matrix" }), null);
  assert.equal(new URLSearchParams(window.location.search).get("panel"), "scan");
  fireEvent.click(screen.getByRole("button", { name: "Collection" }));
  assert.ok(screen.getByRole("button", { name: "Open The Matrix" }));
});

test("the scan result opens unidentified files from the same run in Needs attention", async () => {
  const scan = {
    id: "run-42", state: "done", startedAt: "2026-12-11T12:00:00Z", finishedAt: "2026-12-11T12:01:00Z",
    roots: [], mediaTypes: ["movie"], fingerprint: false, warnings: [], reason: null,
    counts: { total: 3, byConfidence: { confirmed: 1, possible: 0, unmatched: 2 }, byAction: {}, byMediaType: {} },
  };
  stub = installFetch(route((call) => {
    if (call.url === "/api/settings") return json({ settings: [] });
    if (call.url.startsWith("/api/library/scans?")) {
      return json({ scans: [scan], page: { limit: 20, offset: 0, returned: 1, total: 1 } });
    }
    if (call.url.startsWith("/api/library/scans/run-42?")) {
      return json({ scan, items: [], page: { limit: 50, offset: 0, returned: 0, total: 2 } });
    }
    return null;
  }));
  window.history.replaceState(null, "", "/library?panel=scan");
  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Review 2 unidentified files" }));
  assert.equal(screen.getByRole("button", { name: "Needs attention" }).getAttribute("aria-pressed"), "true");
  assert.equal(screen.getByRole("button", { name: "Unidentified files" }).getAttribute("aria-pressed"), "true");
  assert.ok((stub?.calls ?? []).some((call) => call.url.startsWith("/api/library/scans/run-42?confidence=unmatched")));
  assert.equal(screen.queryByRole("button", { name: "Scan and import" }), null);
});

test("Needs attention shows music enrichment review rows with candidates and unmatched files", async () => {
  const attentionRow = {
    catalogKey: "music:release:deezer:701",
    subjectId: "deezer:701",
    root: "/music",
    status: "review",
    attempts: 1,
    nextAttemptAt: null,
    releaseMbid: null,
    lastError: "several MusicBrainz releases match with different track lists",
    enqueuedAt: "2026-12-16T12:00:00.000Z",
    updatedAt: "2026-12-16T12:01:00.000Z",
    processedAt: "2026-12-16T12:01:00.000Z",
    runId: null,
    detail: {
      reason: "several MusicBrainz releases match with different track lists",
      counts: {
        files: 2,
        matched: 1,
        tagsPlanned: 0,
        tagsWritten: 0,
        tagsSkipped: 0,
        tagsRefused: 0,
        tagsFailed: 0,
        artifactsWritten: 0,
        artifactsPlanned: 0,
        artifactsSkipped: 0,
        artifactsRefused: 0,
        artifactsFailed: 0,
      },
      candidates: [
        {
          releaseId: "11111111-1111-1111-1111-111111111111",
          title: "Blue Album",
          artist: "The Band",
          date: "2001-05-15",
          trackCount: 2,
          score: 11,
        },
      ],
      files: [
        { path: "/music/The Band/Blue Album (2001)/01 - First Song.mp3", matched: { disc: 1, track: 1, title: "First Song" }, tag: null },
        { path: "/music/The Band/Blue Album (2001)/02 - Second Song.mp3", matched: null, tag: null },
      ],
    },
  };
  const posts: unknown[] = [];
  stub = installFetch(route((call) => {
    if (call.method === "GET" && call.url.startsWith("/api/library/music/enrich?")) {
      return json({
        rows: [attentionRow],
        counts: { pending: 0, running: 0, review: 1, done: 0, failed: 0, skipped: 0 },
        albums: 1,
        untracked: 0,
        writeTags: true,
        writeMetadata: true,
      });
    }
    if (call.method === "POST" && call.url === "/api/library/music/enrich") {
      posts.push(call.body);
      return json({
        dryRun: false,
        runId: "queue-run-attention",
        scanned: 1,
        matched: 1,
        eligible: 1,
        wouldQueue: 0,
        queued: 1,
        keys: [attentionRow.catalogKey],
        complete: true,
        nextOffset: null,
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=music-enrichment");
  render(<LibraryPage />);
  assert.equal(screen.getByRole("button", { name: "Needs attention" }).getAttribute("aria-pressed"), "true");
  assert.equal(screen.getByRole("button", { name: "Music enrichment" }).getAttribute("aria-pressed"), "true");
  assert.ok(await screen.findByText("music:release:deezer:701"));
  assert.match(document.body.textContent ?? "", /needs attention/);
  assert.match(document.body.textContent ?? "", /several MusicBrainz releases match/);
  assert.match(document.body.textContent ?? "", /1 of 2 files matched/);
  assert.match(document.body.textContent ?? "", /Candidate releases \(1\)/);
  assert.match(document.body.textContent ?? "", /Blue Album/);
  assert.match(document.body.textContent ?? "", /Unmatched files \(1\)/);
  assert.match(document.body.textContent ?? "", /02 - Second Song\.mp3/);
  assert.ok(
    (stub?.calls ?? []).some((call) => call.url.startsWith("/api/library/music/enrich?attention=true")),
  );
  fireEvent.click(screen.getByRole("button", { name: "Queue again" }));
  await screen.findByText(/Queued music:release:deezer:701 for another enrichment attempt/);
  assert.deepEqual(posts[0], {
    mode: "backfill",
    dryRun: false,
    confirm: true,
    requeue: true,
    catalogKeys: ["music:release:deezer:701"],
  });
  assertNoForbiddenText();
});

test("metadata review groups candidates for a title and posts the exact selected match", async () => {
  const alternate = { ...CANDIDATE, id: 21, name: "Another Matrix", originalTitle: "Another Matrix Original" };
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [], candidates: [CANDIDATE] });
    }
    if (call.url.startsWith("/api/library/review?")) {
      return json({ candidates: [CANDIDATE, alternate], page: { limit: 50, offset: 0, returned: 2 } });
    }
    if (call.url === "/api/library/review/12/accept" && call.method === "POST") {
      return json({ candidate: { ...CANDIDATE, state: "accepted" } });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=matches");
  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));
  const drawer = screen.getByRole("dialog", { name: "The Matrix" });
  assert.ok(await within(drawer).findByText("Library title: The Matrix"));
  assert.equal((await within(drawer).findAllByText("A hacker learns the truth.")).length, 2);
  assert.ok(await within(drawer).findByText("A hacker learns the world is a simulation."));
  assert.ok(await within(drawer).findByText("Original title: Another Matrix Original"));
  assert.ok(drawer.querySelector('img[src="https://image.tmdb.org/t/p/w342/matrix.jpg"]'));
  const choices = await within(drawer).findAllByRole("button", { name: "Use this match" });
  assert.equal(choices.length, 2);
  const firstChoice = choices[0];
  assert.ok(firstChoice);
  fireEvent.click(firstChoice);
  await waitFor(() => {
    const post = (stub?.calls ?? []).find((call) => call.url === "/api/library/review/12/accept");
    assert.ok(post, "the accept route was not called");
    assert.equal(post.method, "POST");
  });
  assert.ok(await screen.findByText(/Matched to “The Matrix”\./));
});

test("the review queue can re-search a candidate", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/catalog/movie%3Amovie%3Atmdb%3A603") {
      return json({ title: MATRIX, files: [], candidates: [CANDIDATE] });
    }
    if (call.url.startsWith("/api/library/review?")) {
      return json({ candidates: [CANDIDATE], page: { limit: 50, offset: 0, returned: 1 } });
    }
    if (call.url === "/api/library/review/12/search" && call.method === "POST") {
      return json({
        candidate: CANDIDATE,
        dryRun: false,
        query: "The Matrix",
        year: 1999,
        found: 2,
        written: 1,
        warnings: [],
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=matches");
  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));
  fireEvent.click(await screen.findByRole("button", { name: "Search again" }));
  await waitFor(() => {
    const post = (stub?.calls ?? []).find((call) => call.url === "/api/library/review/12/search");
    assert.ok(post, "the search route was not called");
    assert.equal(post.method, "POST");
  });
  assert.ok(await screen.findByText(/Found 2 matches/));
});

test("the Library header opens Metadata & artwork directly", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 1, online: 0, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [{ id: "tmdb", available: true, reason: null }],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library");
  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Metadata & artwork" }));
  assert.ok(await screen.findByText("Metadata states"));
  assert.equal(window.location.search, "?panel=metadata");
  assertNoForbiddenText();
});

test("a metadata refresh saves its results and reports both metadata and file writes", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 4, online: 2, partial: 1, stale: 1, missing: 2, review: 1 },
        providers: [{ id: "tmdb", available: false, reason: "no api key" }],
        missingArtwork: 3,
        pendingCandidates: 1,
      });
    }
    if (call.url === "/api/library/metadata/refresh" && call.method === "POST") {
      return json({
        dryRun: false,
        scanned: 5,
        written: 5,
        local: 4,
        online: 0,
        review: 1,
        missing: 0,
        skipped: 0,
        errors: 0,
        complete: true,
        nextOffset: null,
        write: {
          enabled: true,
          scanned: 5,
          written: 4,
          skipped: 1,
          refused: 0,
          failed: 0,
          pages: 1,
          complete: true,
          nextOffset: null,
        },
        items: [],
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);

  assert.ok(await screen.findByText("Metadata states"));
  assert.match(document.body.textContent ?? "", /local · 4/);
  assert.match(document.body.textContent ?? "", /tmdb/);
  assert.match(document.body.textContent ?? "", /no api key/);
  assert.equal(screen.queryByRole("button", { name: "Apply refresh" }), null);
  assert.equal(screen.queryByRole("button", { name: "Preview refresh" }), null);

  fireEvent.click(screen.getByRole("button", { name: "Refresh metadata" }));
  await screen.findByText(/Checked 5 titles: 4 used local metadata, 1 need review\./);
  const refresh = (stub?.calls ?? []).find((call) => call.url === "/api/library/metadata/refresh");
  assert.deepEqual(refresh?.body, {}, "a refresh always saves; no dry-run flag is sent");
  assert.match(document.body.textContent ?? "", /local metadata · 4/);
  assert.match(document.body.textContent ?? "", /needs review · 1/);
  assert.match(document.body.textContent ?? "", /5 catalog records saved to the catalog/);
  assert.match(document.body.textContent ?? "", /NFO and artwork files: 4 written, 1 skipped, 0 refused, 0 failed/);
  assertNoForbiddenText();
});

test("a metadata refresh with library writes off still saves catalog metadata", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 1, online: 0, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    if (call.url === "/api/library/metadata/refresh" && call.method === "POST") {
      return json({
        dryRun: false,
        scanned: 1,
        written: 1,
        local: 1,
        online: 0,
        review: 0,
        missing: 0,
        skipped: 0,
        errors: 0,
        complete: true,
        nextOffset: null,
        write: {
          enabled: false,
          scanned: 0,
          written: 0,
          skipped: 0,
          refused: 0,
          failed: 0,
          pages: 0,
          complete: true,
          nextOffset: null,
        },
        items: [],
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);
  await screen.findByText("Metadata states");
  fireEvent.click(screen.getByRole("button", { name: "Refresh metadata" }));
  await screen.findByText(/1 catalog record saved to the catalog/);
  assert.match(document.body.textContent ?? "", /NFO and artwork files were not written/);
  assert.match(document.body.textContent ?? "", /library\.write_metadata is off/);
  assertNoForbiddenText();
});

test("the metadata refresh streams progress, the current title and a progress bar", async () => {
  const encoder = new TextEncoder();
  const gate = deferred<void>();
  const line = (value: unknown): string => `${JSON.stringify(value)}\n`;
  const report = {
    dryRun: false,
    scanned: 2,
    written: 2,
    local: 0,
    online: 0,
    review: 0,
    missing: 2,
    skipped: 0,
    errors: 0,
    items: [],
    complete: true,
    nextOffset: null,
    write: {
      enabled: false,
      scanned: 0,
      written: 0,
      skipped: 0,
      refused: 0,
      failed: 0,
      pages: 0,
      complete: true,
      nextOffset: null,
    },
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          line({ type: "started", total: 2, catalogTotal: 2, truncated: false }) +
            line({
              type: "progress",
              phase: "start",
              done: 0,
              total: 2,
              current: { catalogKey: MATRIX.catalogKey, mediaType: "movie", name: "The Matrix" },
              counts: { local: 0, online: 0, review: 0, missing: 0, skipped: 0, errors: 0 },
            }) +
            line({
              type: "progress",
              phase: "done",
              done: 1,
              total: 2,
              current: { catalogKey: MATRIX.catalogKey, mediaType: "movie", name: "The Matrix" },
              counts: { local: 0, online: 0, review: 0, missing: 1, skipped: 0, errors: 0 },
              source: "missing",
              state: "missing",
            }) +
            line({
              type: "progress",
              phase: "start",
              done: 1,
              total: 2,
              current: { catalogKey: "movie:movie:tmdb:604", mediaType: "movie", name: "Second Film" },
              counts: { local: 0, online: 0, review: 0, missing: 1, skipped: 0, errors: 0 },
            }),
        ),
      );
      void gate.promise.then(() => {
        controller.enqueue(
          encoder.encode(
            line({
              type: "progress",
              phase: "done",
              done: 2,
              total: 2,
              current: { catalogKey: "movie:movie:tmdb:604", mediaType: "movie", name: "Second Film" },
              counts: { local: 0, online: 0, review: 0, missing: 2, skipped: 0, errors: 0 },
              source: "missing",
              state: "missing",
            }) + line({ type: "report", report }),
          ),
        );
        controller.close();
      });
    },
  });
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 0, online: 0, partial: 0, stale: 0, missing: 2, review: 0 },
        providers: [{ id: "tmdb", available: true, reason: null }],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    if (call.url === "/api/library/metadata/refresh" && call.method === "POST") {
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);
  await screen.findByText("Metadata states");
  fireEvent.click(screen.getByRole("button", { name: "Refresh metadata" }));

  await waitFor(() => {
    assert.match(document.body.textContent ?? "", /Looking up Second Film \(movie\)/);
  });
  assert.match(document.body.textContent ?? "", /Refreshing: 1 \/ 2 titles/);
  const bar = document.querySelector<HTMLProgressElement>("[data-metadata-progress] progress");
  assert.ok(bar, "a progress bar is rendered while the sweep is running");
  assert.equal(bar.max, 2);
  assert.equal(bar.value, 1);

  gate.resolve();
  await waitFor(() => {
    assert.match(document.body.textContent ?? "", /Refresh finished: 2 \/ 2 titles/);
  });
  assert.match(document.body.textContent ?? "", /Checked 2 titles: 2 had no match\./);
  assert.match(document.body.textContent ?? "", /no match · 2/);
  assert.match(document.body.textContent ?? "", /2 catalog records saved to the catalog/);
  assert.match(document.body.textContent ?? "", /NFO and artwork files were not written/);
  assert.equal(screen.queryByText(/preview only/), null);
  assertNoForbiddenText();
});

test("a streamed metadata refresh shows the writer phase before the final report", async () => {
  const encoder = new TextEncoder();
  const gate = deferred<void>();
  const line = (value: unknown): string => `${JSON.stringify(value)}\n`;
  const report = {
    dryRun: false,
    scanned: 1,
    written: 1,
    local: 1,
    online: 0,
    review: 0,
    missing: 0,
    skipped: 0,
    errors: 0,
    items: [],
    complete: true,
    nextOffset: null,
    write: {
      enabled: true,
      scanned: 1,
      written: 1,
      skipped: 0,
      refused: 0,
      failed: 0,
      pages: 1,
      complete: true,
      nextOffset: null,
    },
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          line({ type: "started", total: 1, catalogTotal: 1, truncated: false }) +
            line({
              type: "write",
              write: { scanned: 1, written: 1, skipped: 0, refused: 0, failed: 0, pages: 1 },
            }),
        ),
      );
      void gate.promise.then(() => {
        controller.enqueue(encoder.encode(line({ type: "report", report })));
        controller.close();
      });
    },
  });
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 1, online: 0, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    if (call.url === "/api/library/metadata/refresh" && call.method === "POST") {
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);
  await screen.findByText("Metadata states");
  fireEvent.click(screen.getByRole("button", { name: "Refresh metadata" }));

  await waitFor(() => {
    assert.match(document.body.textContent ?? "", /Writing NFO and artwork: 1 file checked/);
  });
  assert.match(document.body.textContent ?? "", /written · 1/);

  gate.resolve();
  await waitFor(() => {
    assert.match(document.body.textContent ?? "", /Refresh finished: 1 \/ 1 title/);
  });
  assert.match(document.body.textContent ?? "", /NFO and artwork files: 1 written, 0 skipped, 0 refused, 0 failed/);
  assertNoForbiddenText();
});

test("a background refresh running is shown on load and pauses the manual controls", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 1, online: 0, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [{ id: "tmdb", available: true, reason: null }],
        missingArtwork: 0,
        pendingCandidates: 0,
        activeRefresh: {
          id: "job-run-1",
          source: "job",
          startedAt: new Date(Date.now() - 65_000).toISOString(),
          phase: "refresh",
          done: 7,
          total: 10,
          current: { catalogKey: MATRIX.catalogKey, mediaType: "movie", name: MATRIX.name },
          outcome: null,
          counts: { local: 2, online: 1, review: 0, missing: 0, skipped: 4, errors: 0 },
          write: null,
        },
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);

  await screen.findByText(/Background job: 7 \/ 10 titles/);
  assert.match(document.body.textContent ?? "", /A metadata refresh is already running/);
  assert.match(document.body.textContent ?? "", /The Matrix/);
  assert.match(document.body.textContent ?? "", /already up to date · 4/);
  const refreshButton = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh metadata" });
  assert.equal(refreshButton.disabled, true, "a manual refresh waits for the running job");
  assertNoForbiddenText();
});

test("the Library metadata page shows the local artwork cache and its maintenance actions", async () => {
  const posts: { url: string; body: unknown }[] = [];
  const cache = {
    dir: "/artwork",
    enabled: true,
    writable: true,
    images: 1200,
    bytes: 320 * 1024 * 1024,
    oldestFetchedAt: "2026-06-01T00:00:00.000Z",
    newestFetchedAt: "2026-12-12T00:00:00.000Z",
    totalBytes: 1024 * 1024 * 1024 * 1024,
    freeBytes: 640 * 1024 * 1024,
    maxTotalBytes: 4096 * 1024 * 1024,
    retentionDays: 365,
    maxPerRun: 200,
  };
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 1, online: 0, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [{ id: "tmdb", available: true, reason: null }],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    if (call.url === "/api/artwork/cache" && call.method === "GET") return json({ cache });
    if (call.url === "/api/artwork/cache/fetch" && call.method === "POST") {
      posts.push({ url: call.url, body: call.body });
      return json({ dryRun: false, requested: 3, fetched: 2, failed: 1, bytes: 2048, limit: 200 });
    }
    if (call.url === "/api/artwork/cache/prune" && call.method === "POST") {
      posts.push({ url: call.url, body: call.body });
      const dryRun = (call.body as { dryRun?: boolean }).dryRun !== false;
      return json({
        dryRun,
        images: 1200,
        bytes: 319 * 1024 * 1024,
        removed: 2,
        bytesFreed: 1024 * 1024,
        keptReferenced: 1198,
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);
  await screen.findByText("Metadata states");
  assert.ok(await screen.findByText("Local artwork cache"));

  const panel = await screen.findByRole("region", { name: "Cover artwork cache" });
  assert.match(panel.textContent ?? "", /320\.0 MiB of 4\.00 GiB/);
  assert.match(panel.textContent ?? "", /640\.0 MiB/, "the volume's free space is shown");
  assert.match(
    within(panel).getByTestId("artwork-ready").textContent ?? "",
    /Provider images are cached outside your media folders/,
  );
  assert.match(panel.textContent ?? "", /1,200/);

  fireEvent.click(within(panel).getByRole("button", { name: "Fetch missing artwork" }));
  await waitFor(() => assert.equal(posts.length, 1));
  assert.deepEqual(posts[0], { url: "/api/artwork/cache/fetch", body: { dryRun: false } });
  await screen.findByText(/Fetched 2 of 3 missing images/);

  fireEvent.click(within(panel).getByRole("button", { name: "Preview prune" }));
  await waitFor(() => assert.equal(posts.length, 2));
  assert.deepEqual(posts[1], { url: "/api/artwork/cache/prune", body: { dryRun: true } });
  fireEvent.click(await within(panel).findByRole("button", { name: "Remove 2 images" }));
  await waitFor(() => assert.equal(posts.length, 3));
  assert.deepEqual(posts[2], { url: "/api/artwork/cache/prune", body: { dryRun: false } });
  await screen.findByText(/Removed 2 images/);
  assertNoForbiddenText();
});

test("the music enrichment card previews queueing and reverts an album", async () => {
  const posts: { url: string; body: unknown }[] = [];
  const queueRow = {
    catalogKey: "music:release:deezer:123",
    subjectId: "deezer:123",
    root: "/music",
    status: "done",
    attempts: 1,
    nextAttemptAt: null,
    releaseMbid: "11111111-1111-1111-1111-111111111111",
    lastError: null,
    enqueuedAt: "2026-12-16T12:00:00.000Z",
    updatedAt: "2026-12-16T12:01:00.000Z",
    processedAt: "2026-12-16T12:01:00.000Z",
    runId: "enrich-run-1",
    detail: null,
  };
  const revertSteps = (outcome: "planned" | "reverted") => [
    {
      kind: "tag",
      catalogKey: queueRow.catalogKey,
      path: "/music/The Band/Blue Album (2001)/01 - First Song.mp3",
      backupPath: "/music/.held/tag-repair/The Band/Blue Album (2001)/01 - First Song.mp3.1",
      outcome,
      reason: null,
    },
    {
      kind: "nfo",
      catalogKey: queueRow.catalogKey,
      path: "/music/The Band/Blue Album (2001)/album.nfo",
      backupPath: null,
      outcome,
      reason: null,
    },
  ];
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 0, online: 1, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    if (
      call.method === "GET" &&
      call.url.startsWith("/api/library/music/enrich")
    ) {
      return json({
        rows: [queueRow],
        counts: { pending: 0, running: 0, review: 0, done: 1, failed: 0, skipped: 0 },
        albums: 2,
        untracked: 1,
        writeTags: true,
        writeMetadata: true,
      });
    }
    if (call.url === "/api/library/music/enrich" && call.method === "POST") {
      posts.push({ url: call.url, body: call.body });
      const body = (call.body ?? {}) as { dryRun?: boolean };
      const dryRun = body.dryRun !== false;
      return json({
        dryRun,
        runId: dryRun ? null : "queue-run-1",
        scanned: dryRun ? 1 : 2,
        matched: 2,
        eligible: 1,
        wouldQueue: dryRun ? 1 : 0,
        queued: dryRun ? 0 : 2,
        keys: [queueRow.catalogKey],
        complete: true,
        nextOffset: null,
      });
    }
    if (call.url === "/api/library/music/enrich/revert" && call.method === "POST") {
      posts.push({ url: call.url, body: call.body });
      const body = (call.body ?? {}) as { dryRun?: boolean };
      return json({
        catalogKey: queueRow.catalogKey,
        runId: queueRow.runId,
        dryRun: body.dryRun !== false,
        steps: revertSteps(body.dryRun === false ? "reverted" : "planned"),
        counts:
          body.dryRun === false
            ? { planned: 0, reverted: 2, refused: 0, failed: 0 }
            : { planned: 2, reverted: 0, refused: 0, failed: 0 },
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);
  await screen.findByText("Metadata states");
  assert.ok(await screen.findByRole("heading", { name: "Music enrichment" }));
  assert.match(document.body.textContent ?? "", /music\.write_tags on/);
  assert.match(document.body.textContent ?? "", /not queued · 1/);
  assert.match(document.body.textContent ?? "", /done · 1/);

  fireEvent.click(screen.getByRole("button", { name: "Preview queue" }));
  await screen.findByText(/Found 2 albums with files/);
  assert.deepEqual(posts[0], {
    url: "/api/library/music/enrich",
    body: { mode: "backfill", dryRun: true, limit: 500, offset: 0 },
  });

  fireEvent.click(screen.getByRole("button", { name: "Queue all 1 album" }));
  await screen.findByText(/Queued 2 albums for music enrichment/);
  assert.deepEqual(posts[1], {
    url: "/api/library/music/enrich",
    body: { mode: "backfill", dryRun: false, confirm: true, limit: 500, offset: 0 },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Preview revert" }));
  await screen.findByRole("button", { name: "Revert now" });
  assert.match(document.body.textContent ?? "", /01 - First Song\.mp3/);
  assert.deepEqual(posts[2], {
    url: "/api/library/music/enrich/revert",
    body: { catalogKey: queueRow.catalogKey, runId: "enrich-run-1", dryRun: true },
  });

  fireEvent.click(screen.getByRole("button", { name: "Revert now" }));
  await screen.findByText(/Reverted 2 steps/);
  assert.deepEqual(posts[3], {
    url: "/api/library/music/enrich/revert",
    body: { catalogKey: queueRow.catalogKey, runId: "enrich-run-1", dryRun: false },
  });
  assertNoForbiddenText();
});

test("the metadata tool previews, applies and undoes NFO writing", async () => {
  const writeReport = (dryRun: boolean) => ({
    runId: dryRun ? null : "write-1",
    dryRun,
    writeMetadata: true,
    includeArtwork: true,
    scanned: 1,
    matched: 1,
    planned: dryRun ? 1 : 0,
    written: dryRun ? 0 : 1,
    skipped: 0,
    refused: 0,
    failed: 0,
    complete: true,
    nextOffset: null,
    items: [
      {
        catalogKey: MATRIX.catalogKey,
        mediaType: MATRIX.mediaType,
        name: MATRIX.name,
        kind: "nfo",
        targetPath: "/library/The Matrix (1999)/The Matrix.nfo",
        action: "write",
        outcome: dryRun ? "planned" : "written",
        code: null,
        message: null,
        bytes: 120,
        backupPath: null,
        replacesExisting: false,
      },
    ],
  });
  stub = installFetch(route((call) => {
    if (call.url === "/api/library/metadata") {
      return json({
        counts: { local: 1, online: 0, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [{ id: "tmdb", available: true, reason: null }],
        missingArtwork: 0,
        pendingCandidates: 0,
      });
    }
    if (call.url === "/api/library/metadata/write" && call.method === "POST") {
      const body = (call.body ?? {}) as { dryRun?: boolean };
      return json(writeReport(body.dryRun !== false));
    }
    if (/^\/api\/library\/metadata\/write\/[^/]+\/undo$/.test(call.url) && call.method === "POST") {
      const body = (call.body ?? {}) as { dryRun?: boolean };
      const dryRun = body.dryRun !== false;
      return json({
        runId: "write-1",
        dryRun,
        steps: [
          {
            writeId: 1,
            catalogKey: MATRIX.catalogKey,
            kind: "nfo",
            targetPath: "/library/The Matrix (1999)/The Matrix.nfo",
            backupPath: null,
            outcome: dryRun ? "planned" : "undone",
            reason: null,
          },
        ],
        counts: { undone: dryRun ? 0 : 1, refused: 0, failed: 0 },
      });
    }
    return null;
  }));

  window.history.replaceState(null, "", "/library?panel=metadata");
  render(<LibraryPage />);
  await screen.findByText("Metadata states");

  fireEvent.click(screen.getByRole("button", { name: "Preview write" }));
  const apply = await screen.findByRole("button", { name: "Apply write" });
  const preview = (stub?.calls ?? []).find((call) => call.url === "/api/library/metadata/write");
  assert.deepEqual(preview?.body, { dryRun: true });
  assert.ok(screen.getByText("The Matrix"));

  fireEvent.click(apply);
  await waitFor(() => {
    const applied = (stub?.calls ?? []).find(
      (call) => call.url === "/api/library/metadata/write" && (call.body as { confirm?: boolean })?.confirm === true,
    );
    assert.ok(applied, "the apply call was not made");
    assert.deepEqual(applied.body, { dryRun: false, confirm: true });
  });

  fireEvent.click(await screen.findByRole("button", { name: "Preview undo" }));
  const applyUndo = await screen.findByRole("button", { name: "Apply undo" });
  fireEvent.click(applyUndo);
  await waitFor(() => {
    const undone = (stub?.calls ?? []).find(
      (call) => call.url === "/api/library/metadata/write/write-1/undo" && (call.body as { dryRun?: boolean })?.dryRun === false,
    );
    assert.ok(undone, "the undo apply call was not made");
  });
  assert.ok(await screen.findByText(/Undone: 1 files/));
  assertNoForbiddenText();
});

test("the empty-library prompt is only for an unfiltered catalog", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) {
      return json(catalogBody([], { titles: 1, owned: 0, partial: 0, wanted: 1, missing: 0, never: 0 }));
    }
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByText("No local titles yet");

  const media = within(screen.getByRole("group", { name: "Library media" }));
  fireEvent.click(media.getByRole("button", { name: "Music" }));
  await screen.findByText("Nothing matches");
  await waitFor(() => {
    assert.equal(lastCatalogCall().get("mediaType"), "music");
  });
  assert.equal(
    screen.queryByText("No local titles yet"),
    null,
    "a media filter with no owned titles is not an empty library",
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  assert.ok(media.getByRole("button", { name: "All media", pressed: true }));
  await waitFor(() => assert.equal(lastCatalogCall().has("mediaType"), false));
});

const SIMPSONS: CatalogTitleRow = {
  ...MATRIX,
  catalogKey: "tv:series:tmdb:456",
  mediaType: "tv",
  subjectKind: "series",
  subjectId: "tmdb:456",
  name: "The Simpsons",
  fileCount: 3,
  totalBytes: 3_000_000,
  qualityLabels: ["web-1080p"],
  poster: { kind: "local", path: "/tv/The Simpsons/poster.jpg", source: "local-nfo" },
  metadataState: "local",
};

function episodeRow(id: number, season: number, episode: number, name: string): LibraryRow {
  return {
    ...FILE_ROW,
    id,
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: `tmdb:456:s${season}e${episode}`,
    subjectName: "The Simpsons",
    path: `/tv/The Simpsons/Season ${String(season).padStart(2, "0")}/${name}.mkv`,
    sizeBytes: 1_000_000,
    quality: { raterId: "tv.quality", raterVersion: 1, rank: 7, label: "WEB 1080p" },
  };
}

test("a show's files are grouped by season with episode coordinates", async () => {
  const files = [
    episodeRow(1, 3, 2, "The Simpsons - S03E02"),
    episodeRow(2, 1, 1, "The Simpsons - S01E01"),
    episodeRow(3, 3, 1, "The Simpsons - S03E01"),
    episodeRow(4, 1, 2, "The Simpsons - S01E02"),
  ];
  stub = installFetch(route((call) => {
    if (call.url === `/api/library/catalog/${encodeURIComponent(SIMPSONS.catalogKey)}`) {
      return json({ title: SIMPSONS, files, candidates: [] });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([SIMPSONS]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Simpsons" }));
  assert.ok(await screen.findByRole("heading", { name: "The Simpsons" }));

  const seasonOne = (await screen.findByText("Season 1")).closest("details");
  const seasonThree = screen.getByText("Season 3").closest("details");
  assert.ok(seasonOne !== null && seasonThree !== null, "each season is its own group");
  assert.match(
    seasonOne.querySelector("summary")?.textContent ?? "",
    /2 files/,
    "a season names how many files it holds",
  );

  // The episodes inside a season are ordered and labelled with coordinates.
  const labels = [...seasonOne.querySelectorAll("li > button > span:first-child")].map(
    (cell) => cell.textContent,
  );
  assert.deepEqual(labels, ["S01E01", "S01E02"]);
  const threeLabels = [...seasonThree.querySelectorAll("li > button > span:first-child")].map(
    (cell) => cell.textContent,
  );
  assert.deepEqual(threeLabels, ["S03E01", "S03E02"]);

  // A season group is collapsed by default when there is more than one; the
  // only season a show has is open, because collapsing it hides everything.
  assert.equal(seasonOne.open, false);
  assert.equal(seasonThree.open, false);
});

test("a show's tracking options keep the season wording", async () => {
  stub = installFetch(route((call) => {
    if (call.url === `/api/library/catalog/${encodeURIComponent(SIMPSONS.catalogKey)}`) {
      return json({ title: SIMPSONS, files: [], candidates: [] });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([SIMPSONS]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Simpsons" }));
  assert.ok(await screen.findByRole("heading", { name: "The Simpsons" }));
  const tracking = await screen.findByRole("combobox", { name: "Tracking" });

  const labels = within(tracking)
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");
  assert.equal(labels.length, 4);
  assert.ok(labels.some((label) => /track new seasons after my latest/.test(label)));
  assert.ok(labels.some((label) => /fill missing episodes and seasons/.test(label)));
});

test("bulk tracking offers Forward only when every selected title is a show", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([SIMPSONS]));
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Simpsons" });
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select The Simpsons" }));

  const bar = screen.getByRole("group", { name: "Bulk policy" });
  const options = within(within(bar).getByRole("combobox", { name: "Tracking" }))
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");
  assert.equal(options.length, 4);
  assert.ok(options.some((label) => /track new seasons after my latest/.test(label)));
});

test("the Library media choice survives a reload through the URL", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX, ABBEY]));
    return null;
  }));
  window.history.replaceState(null, "", "/library?media=tv");
  render(<LibraryPage />);

  await waitFor(() => assert.equal(lastCatalogCall().get("mediaType"), "tv"));
  const switcher = screen.getByRole("group", { name: "Library media" });
  fireEvent.click(within(switcher).getByRole("button", { name: "Music" }));
  assert.equal(new URLSearchParams(window.location.search).get("media"), "music");
  await waitFor(() => assert.equal(lastCatalogCall().get("mediaType"), "music"));

  cleanup();
  render(<LibraryPage />);
  await waitFor(() => assert.equal(lastCatalogCall().get("mediaType"), "music"));
});

test("a disabled media type in the Library URL is named as not enabled", async () => {
  stub = installFetch(route((call) => {
    if (call.url === "/api/media") return json({ enabled: ["movie"] });
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX]));
    return null;
  }));
  window.history.replaceState(null, "", "/library?media=music");
  render(<LibraryPage />);

  assert.ok(await screen.findByText("Music is not enabled"));
  const switcher = screen.getByRole("group", { name: "Library media" });
  assert.equal(within(switcher).queryByRole("button", { name: "Music" }), null);
  assert.ok(within(switcher).getByRole("button", { name: "Movies" }));
  assertNoForbiddenText();
});

test("episode coordinates fall back to the file name when the row carries none", async () => {
  const files = [
    {
      ...episodeRow(1, 1, 1, "The Simpsons - S01E01"),
      subjectId: "tmdb:456",
      path: "/tv/The Simpsons/The Simpsons - S01E01 - WEB 1080p.mkv",
    },
    {
      ...episodeRow(2, 1, 2, "The Simpsons - S01E02"),
      subjectId: "tmdb:456",
      path: "/tv/The Simpsons/The Simpsons - S01E02 - WEB 1080p.mkv",
    },
  ];
  stub = installFetch(route((call) => {
    if (call.url === `/api/library/catalog/${encodeURIComponent(SIMPSONS.catalogKey)}`) {
      return json({ title: SIMPSONS, files, candidates: [] });
    }
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([SIMPSONS]));
    return null;
  }));

  render(<LibraryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open The Simpsons" }));
  assert.ok(await screen.findByRole("heading", { name: "The Simpsons" }));
  const seasonOne = (await screen.findByText("Season 1")).closest("details");
  assert.ok(seasonOne !== null);
  const labels = [...seasonOne.querySelectorAll("li > button > span:first-child")].map(
    (cell) => cell.textContent,
  );
  assert.deepEqual(labels, ["S01E01", "S01E02"]);
});

test("the catalog backfill previews before it applies wanted items", async () => {
  stub = installFetch(route((call) => {
    if (call.url.startsWith("/api/library/catalog?")) return json(catalogBody([MATRIX, ABBEY]));
    if (call.url === "/api/library/backfill" && call.method === "POST") {
      const dryRun = (call.body as { dryRun?: boolean }).dryRun !== false;
      return json({
        runId: dryRun ? null : "backfill-1",
        dryRun,
        scanned: 2,
        matched: 2,
        wouldCreate: 1,
        created: dryRun ? 0 : 1,
        skipped: 1,
        complete: true,
        nextOffset: null,
        items: [
          {
            catalogKey: "movie:movie:tmdb:603",
            mediaType: "movie",
            subjectKind: "movie",
            subjectId: "tmdb:603",
            subjectName: "The Matrix",
            action: dryRun ? "would-create" : "created",
            reason: null,
            wantedId: "wanted-1",
          },
        ],
      });
    }
    return null;
  }));

  render(<LibraryPage />);
  await screen.findByRole("button", { name: "Open The Matrix" });
  fireEvent.click(screen.getByRole("button", { name: "Library tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Find missing tracked items" }));
  fireEvent.click(screen.getByRole("button", { name: "Preview missing items" }));

  const apply = await screen.findByRole("button", { name: "Add to Wanted" });
  const preview = (stub?.calls ?? []).find((call) => call.url === "/api/library/backfill");
  assert.equal(preview?.method, "POST");
  assert.deepEqual(preview?.body, { dryRun: true });
  assert.match(document.body.textContent ?? "", /1 to add · 2 checked/);

  fireEvent.click(apply);
  await waitFor(() => {
    const posts = (stub?.calls ?? []).filter((call) => call.url === "/api/library/backfill");
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1]?.body, { dryRun: false });
  });
  assert.ok(await screen.findByRole("link", { name: "Wanted" }));
});
