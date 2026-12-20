import "./dom";

import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import DiscoverPage from "../app/discover/page";
import {
  assertNoForbiddenText,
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

const NOW = "2026-12-04T12:00:00.000Z";

function card(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectKind: "movie",
    provider: "tmdb",
    providerId: "603",
    subjectId: "tmdb:603",
    catalogKey: "movie:movie:tmdb:603",
    title: "The Matrix",
    originalTitle: "The Matrix",
    year: 1999,
    date: "1999-03-31",
    overview: "A hacker learns the truth.",
    posterPath: "/matrix.jpg",
    backdropPath: null,
    genreIds: [28],
    genres: ["Action"],
    popularity: 80,
    voteAverage: 8.2,
    voteCount: 20000,
    originalLanguage: "en",
    state: "new",
    ...overrides,
  };
}

function movieBrowse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    media: "movie",
    shelves: [
      {
        id: "trending",
        label: "Trending movies",
        description: "What people are watching this week.",
        cards: [card()],
        error: null,
        stale: false,
      },
    ],
    genres: [{ id: 28, name: "Action" }, { id: 18, name: "Drama" }],
    selectedGenre: null,
    region: "",
    language: "en-US",
    tvWantDefault: "latest",
    generatedAt: NOW,
    provider: { available: true, reason: null },
    ...overrides,
  };
}

function tvBrowse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    media: "tv",
    shelves: [
      {
        id: "trending",
        label: "Trending shows",
        description: "What people are watching this week.",
        cards: [
          card({
            id: "tv:series:tmdb:1399",
            mediaType: "tv",
            subjectKind: "series",
            providerId: "1399",
            subjectId: "tmdb:1399",
            catalogKey: "tv:series:tmdb:1399",
            title: "Game of Thrones",
            year: 2011,
            genres: ["Drama"],
          }),
        ],
        error: null,
        stale: false,
      },
    ],
    genres: [{ id: 18, name: "Drama" }],
    selectedGenre: null,
    region: "",
    language: "en-US",
    tvWantDefault: "latest",
    generatedAt: NOW,
    provider: { available: true, reason: null },
    ...overrides,
  };
}

function mediaBody(enabled: string[] = ["movie", "tv", "music"]): Record<string, unknown> {
  return { media: [], enabled, count: enabled.length };
}

function detailsBody(catalogKey: string | null): Record<string, unknown> {
  const key = catalogKey ?? "movie:movie:tmdb:603";
  if (key.startsWith("tv:")) {
    return {
      catalogKey: key,
      mediaType: "tv",
      provider: "tmdb",
      providerId: "1399",
      subjectKind: "series",
      subjectId: "tmdb:1399",
      title: "Game of Thrones",
      originalTitle: "Game of Thrones",
      year: 2011,
      overview: "Noble houses vie for the throne.",
      genres: ["Drama", "Sci-Fi & Fantasy"],
      runtimeMinutes: 54,
      state: "new",
      posterPath: "/1399-poster.jpg",
      backdropPath: "/1399-backdrop.jpg",
      logoPath: "/1399-logo.png",
      backdrops: ["/1399-backdrop.jpg"],
      logos: ["/1399-logo.png"],
      cast: [{ id: "1", name: "Emilia Clarke", character: "Daenerys Targaryen", order: 0, profilePath: "/emilia.jpg" }],
      seasons: [{
        seasonNumber: 1, name: "Season 1", overview: "Winter is coming.",
        airDate: "2011-04-17", episodeCount: 10, posterPath: "/s1.jpg",
      }],
      collection: null,
      tagline: "Winter is coming.",
      certification: "TV-MA",
      releaseDate: "2011-04-17",
      endDate: "2019-05-19",
      status: "Ended",
      homepage: null,
      countries: ["United States of America"],
      studios: ["HBO"],
      directors: [],
      writers: [],
      creators: ["David Benioff", "D. B. Weiss"],
      keywords: ["fantasy"],
      imdbId: "tt0944947",
      tmdbId: "1399",
      tvdbId: "121361",
      recommendations: [card({
        id: "tv:series:tmdb:94997",
        mediaType: "tv",
        subjectKind: "series",
        providerId: "94997",
        subjectId: "tmdb:94997",
        catalogKey: "tv:series:tmdb:94997",
        title: "House of the Dragon",
        originalTitle: "House of the Dragon",
        year: 2022,
        posterPath: "/hotd.jpg",
        state: "wanted",
      })],
      ratings: [{ source: "IMDb", value: 9.2, scale: 10 }],
      ratingsWarning: null,
    };
  }
  return {
    catalogKey: key,
    mediaType: "movie",
    provider: "tmdb",
    providerId: "603",
    subjectKind: "movie",
    subjectId: "tmdb:603",
    title: "The Matrix",
    originalTitle: "The Matrix",
    year: 1999,
    overview: "A hacker learns the truth.",
    genres: ["Action"],
    runtimeMinutes: 136,
    state: "new",
    posterPath: "/matrix.jpg",
    backdropPath: "/603-backdrop.jpg",
    logoPath: null,
    backdrops: ["/603-backdrop.jpg"],
    logos: [],
    cast: [{ id: "2", name: "Keanu Reeves", character: "Neo", order: 0, profilePath: "/keanu.jpg" }],
    seasons: [],
    collection: null,
    tagline: "Welcome to the Real World.",
    certification: "R",
    releaseDate: "1999-03-31",
    endDate: null,
    status: "Released",
    homepage: null,
    countries: ["United States of America"],
    studios: ["Warner Bros."],
    directors: ["Lana Wachowski", "Lilly Wachowski"],
    writers: ["Lana Wachowski"],
    creators: [],
    keywords: ["cyberpunk"],
    imdbId: "tt0133093",
    tmdbId: "603",
    tvdbId: null,
    recommendations: [],
    ratings: [{ source: "TMDB", value: 7.5, scale: 10 }],
    ratingsWarning: null,
  };
}

function baseHandler(respond: (call: FetchCall) => Response | Promise<Response> | null) {
  return (call: FetchCall): Response | Promise<Response> => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url.startsWith("/api/features")) {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/media") return json(mediaBody());
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover") {
      return json(url.searchParams.get("media") === "tv" ? tvBrowse() : movieBrowse());
    }
    if (url.pathname === "/api/discover/shelf") {
      const page = Number(url.searchParams.get("page") ?? "1");
      return json({
        media: url.searchParams.get("media") ?? "movie",
        shelfId: url.searchParams.get("shelf") ?? "trending",
        label: "Trending movies",
        description: "Most viewed and searched on TMDB worldwide this week.",
        cards: [card({
          id: `movie:movie:tmdb:60${page}`,
          catalogKey: `movie:movie:tmdb:60${page}`,
          providerId: `60${page}`,
          title: `Shelf Film ${page}`,
        })],
        error: null,
        stale: false,
        page,
        totalPages: 2,
        hasMore: page < 2,
        genres: [{ id: 28, name: "Action" }, { id: 18, name: "Drama" }],
        selectedGenre: url.searchParams.get("genre") === null ? null : Number(url.searchParams.get("genre")),
        region: "",
        language: "en-US",
        generatedAt: NOW,
        provider: { available: true, reason: null },
      });
    }
    if (url.pathname === "/api/discover/search") {
      return json({
        media: url.searchParams.get("media") ?? "movie",
        query: url.searchParams.get("q") ?? "",
        selectedGenre: url.searchParams.get("genre") === null ? null : Number(url.searchParams.get("genre")),
        cards: [card()],
        page: 1,
        totalPages: 1,
        hasMore: false,
        generatedAt: NOW,
        provider: { available: true, reason: null },
      });
    }
    if (url.pathname === "/api/discover/details") {
      return json(detailsBody(url.searchParams.get("catalogKey")));
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

test("the workspace switches media and shows music picks without starting a run", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    if (call.url.startsWith("/api/discover?")) return null;
    if (call.url === "/api/discover/music") {
      return json({
        runId: "music-run",
        generatedAt: NOW,
        cards: [
          {
            catalogKey: "music:release:rel-1",
            subjectId: "rel-1",
            title: "An Album",
            explanation: "Matched your taste for power metal.",
            score: 4.5,
            coverId: "ab123456-1234-1234-1234-123456789abc",
          },
        ],
      });
    }
    return null;
  }));

  render(<DiscoverPage />);

  assert.ok(await screen.findByText("The Matrix"));
  assert.ok(screen.getByRole("heading", { name: "Trending movies" }));
  assert.ok(screen.getByRole("option", { name: "Action" }));
  assert.ok(screen.getByRole("option", { name: "All genres" }));
  assert.match(document.body.textContent ?? "", /TMDb API/);
  assertNoForbiddenText();

  // Movie tab is active; TV and Music are available.
  const tabs = within(screen.getByRole("group", { name: "Discover media" }));
  assert.equal(tabs.getByRole("button", { name: "Movies" }).getAttribute("aria-pressed"), "true");
  fireEvent.click(tabs.getByRole("button", { name: "TV" }));

  assert.ok(await screen.findByText("Game of Thrones"));
  assert.ok(calls.some((call) => call.url.startsWith("/api/discover?media=tv")));
  assert.equal(calls.some((call) => call.url.startsWith("/api/discover/details")), false);
  fireEvent.click(screen.getByRole("button", { name: "Open Game of Thrones" }));
  assert.ok(await screen.findByLabelText("Season mode for Game of Thrones"));
  assert.ok(await screen.findByText("Daenerys Targaryen"));
  assert.ok(screen.getByText("Sci-Fi & Fantasy"));
  assert.ok(screen.getByText("9.2 / 10"));
  assert.equal(screen.getByRole("link", { name: "View on IMDb" }).getAttribute("href"), "https://www.imdb.com/title/tt0944947/");
  assert.ok(document.querySelector('img[src="https://image.tmdb.org/t/p/w1280/1399-backdrop.jpg"]'));
  assert.ok(document.querySelector('img[src="https://image.tmdb.org/t/p/w500/1399-logo.png"]'));
  assert.ok(document.querySelector('img[src="https://image.tmdb.org/t/p/h632/emilia.jpg"]'));
  assert.ok(document.querySelector('img[src="https://image.tmdb.org/t/p/w342/s1.jpg"]'));
  assert.ok(screen.getByRole("button", { name: "Use backdrop 1 as the backdrop" }));
  assert.ok(screen.getByRole("link", { name: "Logo 1" }));
  assert.ok(screen.getByRole("heading", { name: "Seasons" }));
  assert.ok(await screen.findByRole("heading", { name: "More like this" }));
  assert.ok(screen.getByRole("button", { name: /House of the Dragon/ }));
  fireEvent.click(screen.getByRole("button", { name: /Back to Discover/ }));

  const tabsAgain = within(await screen.findByRole("group", { name: "Discover media" }));
  fireEvent.click(tabsAgain.getByRole("button", { name: "Music" }));
  assert.ok(await screen.findByText("An Album"));
  fireEvent.click(screen.getByRole("button", { name: "Open An Album" }));
  assert.ok(await screen.findByText("Matched your taste for power metal."));
  assert.ok(document.querySelector('img[src*="coverartarchive.org/release/"]'));
  assert.equal(calls.some((call) => call.method === "POST"), false);
});

test("genre controls filter the shelves and search sends the debounced query", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover/search") {
      return json({
        media: "movie",
        query: url.searchParams.get("q") ?? "",
        selectedGenre: null,
        cards: [card({ title: "The Matrix Reloaded", catalogKey: "movie:movie:tmdb:604", providerId: "604" })],
        generatedAt: NOW,
        provider: { available: true, reason: null },
      });
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");

  fireEvent.change(screen.getByRole("combobox", { name: "Genre" }), { target: { value: "18" } });
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url.includes("genre=18")));
  });

  fireEvent.change(screen.getByRole<HTMLInputElement>("searchbox", { name: "Search movies" }), {
    target: { value: "matrix" },
  });
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url.includes("/api/discover/search?media=movie&genre=18&q=matrix")));
  }, { timeout: 2000 });
  assert.ok(await screen.findByText("The Matrix Reloaded"));
});

test("Browse selection survives a layout change and reports individual refusals", async () => {
  const sent: unknown[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url.startsWith("/api/discover?")) {
      return json(movieBrowse({
        shelves: [{
          id: "trending", label: "Trending movies", description: "", error: null, stale: false,
          cards: [card(), card({
            catalogKey: "movie:movie:tmdb:604", providerId: "604", title: "Another Film", posterPath: null,
          })],
        }],
      }));
    }
    if (call.url === "/api/discover/want") {
      sent.push(call.body);
      return (call.body as { tmdbId: string }).tmdbId === "604"
        ? json({ error: { message: "already owned" } }, 409)
        : json({ created: 1 });
    }
    return null;
  }));
  const confirm = window.confirm.bind(window);
  window.confirm = () => true;
  try {
    render(<DiscoverPage />);
    await screen.findByText("Another Film");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("button", { name: "Select shown" }));
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    await screen.findByText("2 selected");
    fireEvent.click(screen.getByRole("button", { name: "Want selected" }));
    await screen.findByText("Added 1 of 2 titles to Wanted.");
    assert.ok(screen.getByText(/Another Film:.*already owned/));
    assert.equal(screen.queryByRole("checkbox", { name: "Select The Matrix" }), null);
    assert.equal(screen.getByRole<HTMLInputElement>("checkbox", { name: "Select Another Film" }).checked, true);
    assert.deepEqual(sent, [{ media: "movie", tmdbId: "603" }, { media: "movie", tmdbId: "604" }]);
  } finally {
    window.confirm = confirm;
  }
});

test("Want and Dismiss post the card identity, and TV sends the selected mode", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover/want" && call.method === "POST") {
      return json({ created: 1, createdIds: ["w1"], items: [], seasons: [1] });
    }
    if (url.pathname === "/api/discover/dismiss" && call.method === "POST") {
      return json({ dismissed: true });
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");

  fireEvent.click(screen.getByRole("button", { name: "Want The Matrix" }));
  await waitFor(() => {
    assert.ok(calls.some((call) => call.method === "POST" && call.url === "/api/discover/want"));
  });
  const movieWant = calls.find((call) => call.url === "/api/discover/want");
  assert.deepEqual(movieWant?.body, { media: "movie", tmdbId: "603" });
  assert.ok(await screen.findByText(/Wanted The Matrix/));

  const tabs = within(screen.getByRole("group", { name: "Discover media" }));
  fireEvent.click(tabs.getByRole("button", { name: "TV" }));
  assert.ok(await screen.findByText("Game of Thrones"));
  fireEvent.click(screen.getByRole("button", { name: "Open Game of Thrones" }));
  const mode = await screen.findByLabelText<HTMLSelectElement>("Season mode for Game of Thrones");
  assert.equal(mode.value, "latest");
  fireEvent.change(mode, { target: { value: "all" } });
  fireEvent.click(screen.getByRole("button", { name: "Want Game of Thrones" }));
  await waitFor(() => {
    assert.ok(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.url === "/api/discover/want" &&
          (call.body as { media?: string }).media === "tv",
      ),
    );
  });
  const tvWant = calls.find(
    (call) =>
      call.method === "POST" &&
      call.url === "/api/discover/want" &&
      (call.body as { media?: string }).media === "tv",
  );
  assert.deepEqual(tvWant?.body, { media: "tv", tmdbId: "1399", mode: "all" });

  fireEvent.click(screen.getByRole("button", { name: /Back to Discover/ }));
  const tabsAgain = within(await screen.findByRole("group", { name: "Discover media" }));
  fireEvent.click(tabsAgain.getByRole("button", { name: "Movies" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open The Matrix" }));
  fireEvent.click(await screen.findByRole("button", { name: "Not interested" }));
  await waitFor(() => {
    assert.ok(calls.some((call) => call.method === "POST" && call.url === "/api/discover/dismiss"));
  });
  const dismiss = calls.find((call) => call.url === "/api/discover/dismiss");
  assert.deepEqual(dismiss?.body, { media: "movie", tmdbId: "603" });
});

test("the Want menu offers best quality, not interested and an IMDb link", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    if (call.url === "/api/discover/want" && call.method === "POST") return json({ created: 1 });
    if (call.url === "/api/discover/dismiss" && call.method === "POST") return json({ dismissed: true });
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");
  fireEvent.click(screen.getByRole("button", { name: "More actions for The Matrix" }));
  const imdb = await screen.findByRole("menuitem", { name: "Open in IMDb" });
  assert.equal(imdb.getAttribute("href"), "https://www.imdb.com/title/tt0133093/");
  assert.ok(screen.getByRole("menuitem", { name: "Not interested" }));

  fireEvent.click(screen.getByRole("menuitem", { name: "Not interested" }));
  await waitFor(() => {
    assert.ok(calls.some((call) => call.method === "POST" && call.url === "/api/discover/dismiss"));
  });
  await screen.findByText(/Dismissed The Matrix/);

  fireEvent.click(screen.getByRole("button", { name: "More actions for The Matrix" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Want — best quality" }));
  await waitFor(() => {
    const want = calls.find((call) => call.method === "POST" && call.url === "/api/discover/want");
    assert.deepEqual(want?.body, { media: "movie", tmdbId: "603", quality: "best" });
  });
  await screen.findByText(/Best quality requested/);
});

function tvCard(providerId: string, title: string): Record<string, unknown> {
  return card({
    id: `tv:series:tmdb:${providerId}`,
    mediaType: "tv",
    subjectKind: "series",
    providerId,
    subjectId: `tmdb:${providerId}`,
    catalogKey: `tv:series:tmdb:${providerId}`,
    title,
    year: 2011,
    genres: ["Drama"],
  });
}

test("TV card actions offer want everything and best quality directly", async () => {
  const posts: unknown[] = [];
  const tvCards = [
    tvCard("1399", "Game of Thrones"),
    tvCard("1400", "Show Two"),
    tvCard("1401", "Show Three"),
    tvCard("1402", "Show Four"),
  ];
  stub = installFetch(baseHandler((call) => {
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover" && url.searchParams.get("media") === "tv") {
      return json(tvBrowse({
        shelves: [{
          id: "trending", label: "Trending shows", description: "", error: null, stale: false,
          cards: tvCards,
        }],
      }));
    }
    if (url.pathname === "/api/discover/want" && call.method === "POST") {
      posts.push(call.body);
      return json({ created: 1, createdIds: ["w1"], items: [], seasons: [1] });
    }
    return null;
  }));

  render(<DiscoverPage />);
  const tabs = within(await screen.findByRole("group", { name: "Discover media" }));
  fireEvent.click(tabs.getByRole("button", { name: "TV" }));
  await screen.findByText("Game of Thrones");

  fireEvent.click(screen.getByRole("button", { name: "Want Game of Thrones" }));
  await waitFor(() => {
    assert.deepEqual(posts[0], { media: "tv", tmdbId: "1399", mode: "latest" });
  });

  fireEvent.click(screen.getByRole("button", { name: "More actions for Show Two" }));
  assert.ok(await screen.findByRole("menuitem", { name: "Want everything" }));
  assert.ok(screen.getByRole("menuitem", { name: "Want — best quality" }));
  assert.ok(screen.getByRole("menuitem", { name: "Want everything — best quality" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Want everything" }));
  await waitFor(() => {
    assert.deepEqual(posts[1], { media: "tv", tmdbId: "1400", mode: "all" });
  });
  assert.ok(await screen.findByText(/All aired seasons requested/));

  fireEvent.click(screen.getByRole("button", { name: "More actions for Show Three" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Want — best quality" }));
  await waitFor(() => {
    assert.deepEqual(posts[2], {
      media: "tv",
      tmdbId: "1401",
      mode: "latest",
      quality: "best",
    });
  });

  fireEvent.click(screen.getByRole("button", { name: "More actions for Show Four" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Want everything — best quality" }));
  await waitFor(() => {
    assert.deepEqual(posts[3], {
      media: "tv",
      tmdbId: "1402",
      mode: "all",
      quality: "best",
    });
  });
});

test("the card actions stay reachable in list layout", async () => {
  const posts: unknown[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/discover/want" && call.method === "POST") {
      posts.push(call.body);
      return json({ created: 1, createdIds: ["w1"], items: [], seasons: [1] });
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  fireEvent.click(screen.getByRole("button", { name: "Want The Matrix" }));
  await waitFor(() => assert.deepEqual(posts[0], { media: "movie", tmdbId: "603" }));
});

test("a show with only future seasons keeps its status badge and loses the Want button", async () => {
  stub = installFetch(baseHandler((call) => {
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover/want" && call.method === "POST") {
      return json({ created: 0, createdIds: [], items: [], seasons: [] });
    }
    return null;
  }));

  render(<DiscoverPage />);
  const tabs = within(await screen.findByRole("group", { name: "Discover media" }));
  fireEvent.click(tabs.getByRole("button", { name: "TV" }));
  await screen.findByText("Game of Thrones");
  fireEvent.click(screen.getByRole("button", { name: "Want Game of Thrones" }));

  assert.ok(await screen.findByText("Tracking future seasons"));
  assert.equal(screen.queryByRole("button", { name: "Want Game of Thrones" }), null);
});

test("missing TMDB explains itself and shelf errors keep stale cards visible", async () => {
  stub = installFetch(baseHandler((call) => {
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover" && url.searchParams.get("media") === "movie") {
      return json(
        movieBrowse({
          shelves: [],
          genres: [],
          provider: { available: false, reason: "set lookups.tmdb_api_key; TMDB needs a key" },
        }),
      );
    }
    return null;
  }));

  render(<DiscoverPage />);
  assert.ok(await screen.findByText("Discover needs TMDB"));
  assert.ok(screen.getByText(/set lookups\.tmdb_api_key/));

  cleanup();
  stub.restore();
  stub = installFetch(baseHandler((call) => {
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover" && url.searchParams.get("media") === "movie") {
      return json(
        movieBrowse({
          shelves: [
            {
              id: "popular",
              label: "Popular movies",
              description: "What people are watching.",
              cards: [card()],
              error: "popular is down",
              stale: true,
            },
          ],
        }),
      );
    }
    return null;
  }));

  render(<DiscoverPage />);
  assert.ok(await screen.findByRole("heading", { name: "Popular movies" }));
  assert.ok(screen.getByText(/Showing the last good results/));
  assert.ok(screen.getByText("stale"));
  assert.ok(screen.getByText("The Matrix"));
});

test("only the enabled media tabs are offered", async () => {
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/media") return json(mediaBody(["tv"]));
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("Game of Thrones");
  const tabs = screen.getByRole("group", { name: "Discover media" });
  assert.equal(within(tabs).queryByRole("button", { name: "Movies" }), null);
  assert.ok(within(tabs).getByRole("button", { name: "TV" }));
  assert.equal(within(tabs).queryByRole("button", { name: "Music" }), null);
});

test("a disabled media type in the Discover URL is named as not enabled", async () => {
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/media") return json(mediaBody(["tv"]));
    return null;
  }));
  window.history.replaceState(null, "", "/discover?media=music");

  render(<DiscoverPage />);
  assert.ok(await screen.findByText("Music is not enabled"));
  assert.ok(
    !(stub?.calls ?? []).some((call) => call.url.startsWith("/api/discover?media=music")),
    "a disabled media URL does not silently fall back to another type",
  );
  assertNoForbiddenText();
});

test("the quality bar shows acquisition status and a saved card opens its exact Wanted entry", async () => {
  const media = {
    media: [
      {
        mediaType: "music",
        enabled: true,
        acquire: true,
        quality: { profile: "any", ceiling: "any", cutoff: "none", upgradeAllowed: true },
        domains: ["music.release"],
        library: 0,
        wanted: 0,
        settings: 0,
      },
      {
        mediaType: "movie",
        enabled: true,
        acquire: false,
        quality: { profile: "bluray-1080p", ceiling: "remux-1080p", cutoff: "bluray-2160p", upgradeAllowed: false },
        domains: ["movie.feature"],
        library: 4,
        wanted: 2,
        settings: 0,
      },
      {
        mediaType: "tv",
        enabled: true,
        acquire: true,
        quality: { profile: "any", ceiling: "any", cutoff: "none", upgradeAllowed: true },
        domains: ["tv.episode"],
        library: 0,
        wanted: 0,
        settings: 0,
      },
    ],
    enabled: ["movie", "tv", "music"],
    count: 3,
  };
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/media") return json(media);
    if (call.url === "/api/wanted/domains") return json({
      domains: [{ id: "movie.feature", mediaType: "movie", label: "Movies", sources: [],
        counts: { total: 2, byState: { wanted: 2 } } }],
      states: ["wanted"], transitions: { wanted: ["found"] },
    });
    if (
      call.url.startsWith("/api/wanted?domainId=movie.feature") &&
      call.url.includes("catalogKey=movie%3Amovie%3Atmdb%3A603")
    ) {
      return json({ items: [{
        id: "matrix", domainId: "movie.feature", mediaType: "movie", subjectId: "tmdb:603", subjectName: "The Matrix",
        catalogKey: "movie:movie:tmdb:603", state: "wanted", updatedAt: NOW, reason: null, runId: null,
      }] });
    }
    if (call.url === "/api/discover/want" && call.method === "POST") {
      return json({ created: 1, createdIds: ["w1"], items: [], seasons: [1] });
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");

  assert.ok(screen.getByText(/Auto-download is off for Movies/));
  assert.match(document.body.textContent ?? "", /profile bluray-1080p · ceiling remux-1080p · cutoff bluray-2160p · upgrades off/);
  assert.equal(
    screen.getByRole("link", { name: "Quality gate settings" }).getAttribute("href"),
    "/settings?scope=movie&category=media#setting-media.movie.quality.profile",
  );
  assert.equal(
    screen.getByRole("link", { name: "Turn on auto-download" }).getAttribute("href"),
    "/settings?scope=movie&category=media#setting-media.movie.acquire",
  );
  assert.ok(screen.getByRole("button", { name: "Wanted · 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Want The Matrix" }));
  assert.ok(await screen.findByText(/Wanted The Matrix\. Auto-download is off/));
  fireEvent.click(screen.getByRole("button", { name: "View The Matrix in Wanted" }));
  assert.equal(new URLSearchParams(window.location.search).get("title"), "movie:movie:tmdb:603");
  assert.ok(await screen.findByRole("dialog", { name: "The Matrix" }));
  assertNoForbiddenText();
});


test("genre browsing pages TMDB discover, shows a clearable chip, and search keeps the genre", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover/search") {
      return json({
        media: "movie",
        query: url.searchParams.get("q") ?? "",
        selectedGenre: 18,
        cards: [card({
          title: "The Matrix Reloaded",
          catalogKey: "movie:movie:tmdb:604",
          providerId: "604",
        })],
        page: 1,
        totalPages: 1,
        hasMore: false,
        generatedAt: NOW,
        provider: { available: true, reason: null },
      });
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");

  fireEvent.change(screen.getByRole("combobox", { name: "Genre" }), { target: { value: "18" } });
  assert.ok(await screen.findByRole("heading", { name: "Popular in Drama" }));
  assert.ok(await screen.findByText("Shelf Film 1"));
  assert.ok(calls.some((call) => call.url.includes("/api/discover/shelf?media=movie&genre=18") && call.url.includes("page=1")));
  assert.equal(screen.queryByRole("combobox", { name: "Shelf" }), null, "the shelf selector is hidden while a genre is active");
  assert.ok(screen.getByRole("button", { name: "Clear genre filter" }));

  fireEvent.change(screen.getByRole<HTMLInputElement>("searchbox", { name: "Search movies" }), {
    target: { value: "matrix" },
  });
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url.includes("/api/discover/search?media=movie&genre=18&q=matrix")));
  }, { timeout: 2000 });
  assert.ok(await screen.findByText("The Matrix Reloaded"));
  assert.ok(screen.getByRole("button", { name: "Clear genre filter" }), "search still shows the active genre");

  fireEvent.click(screen.getByRole("button", { name: "Clear genre filter" }));
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url.match(/^\/api\/discover\?media=movie$/) !== null));
  });
});

test("a paged shelf appends the next page and dedupes cards across pages", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/discover" && url.searchParams.get("media") === "movie") {
      return json(movieBrowse({
        shelves: [{
          id: "trending",
          label: "Trending movies",
          description: "Most viewed and searched on TMDB worldwide this week.",
          cards: [card()],
          error: null,
          stale: false,
          page: 1,
          totalPages: 2,
          hasMore: true,
        }],
      }));
    }
    if (url.pathname === "/api/discover/shelf" && url.searchParams.get("page") === "2") {
      return json({
        media: "movie",
        shelfId: "trending",
        label: "Trending movies",
        description: "Most viewed and searched on TMDB worldwide this week.",
        cards: [
          card(),
          card({
            id: "movie:movie:tmdb:701",
            catalogKey: "movie:movie:tmdb:701",
            providerId: "701",
            title: "Second Page Film",
          }),
        ],
        error: null,
        stale: false,
        page: 2,
        totalPages: 2,
        hasMore: false,
        genres: [],
        selectedGenre: null,
        region: "",
        language: "en-US",
        generatedAt: NOW,
        provider: { available: true, reason: null },
      });
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  assert.ok(await screen.findByText("Second Page Film"));
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url.includes("/api/discover/shelf?media=movie&shelf=trending&page=2")));
  });
  assert.equal(screen.getAllByText("The Matrix").length, 1, "the duplicate card is not rendered twice");
  assert.ok(screen.getByText("End of the list."));
});

test("availability is manual, reports below-quality releases and force-fetches from the drawer", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    if (call.url === "/api/discover/availability" && call.method === "POST") {
      return json({
        media: "movie",
        tmdbId: "603",
        catalogKey: "movie:movie:tmdb:603",
        title: "The Matrix",
        releaseDate: "1999-03-31",
        released: true,
        outcome: "below-quality",
        items: [{
          season: null,
          subjectId: "tmdb:603",
          subjectName: "The Matrix (1999)",
          outcome: "below-quality",
          considered: 1,
          approved: 0,
          rejected: 1,
          deferred: 0,
          candidates: [{
            indexerId: "site-1",
            indexerName: "Site One",
            guid: "guid-weak",
            infoHash: null,
            title: "The.Matrix.1999.GRP",
            sizeBytes: 1_000_000_000,
            seeders: 5,
            quality: {},
            rating: { label: "Unknown", rank: -1 },
            outcome: "rejected",
            gate: "quality_unknown",
            reason: "quality could not be determined from the candidate",
            grabbed: null,
            inClient: false,
          }],
          note: null,
        }],
        note: null,
        generatedAt: NOW,
      });
    }
    if (call.url === "/api/discover/fetch" && call.method === "POST") {
      return json({
        dryRun: false,
        decisionId: 7,
        overrideUsed: true,
        preview: {
          title: "The.Matrix.1999.GRP",
          qualityLabel: "Unknown",
          approved: false,
          overrideRequired: true,
          gate: "quality_unknown",
          reason: "quality could not be determined from the candidate",
          grabbed: null,
          inClient: false,
        },
        grab: {
          id: "grab-1",
          state: "downloading",
          clientId: "client-1",
          clientItemId: "item-1",
          endReason: null,
          decisionId: 7,
        },
        wantedId: "wanted-603",
        catalogKey: "movie:movie:tmdb:603",
      }, 201);
    }
    return null;
  }));

  render(<DiscoverPage />);
  await screen.findByText("The Matrix");
  fireEvent.click(screen.getByRole("button", { name: "Open The Matrix" }));

  const check = await screen.findByRole("button", { name: "Check availability" });
  assert.equal(
    calls.some((call) => call.method === "POST" && call.url === "/api/discover/availability"),
    false,
    "opening the title view does not search sites",
  );
  fireEvent.click(check);
  assert.ok(await screen.findByText("Below your target quality"));
  assert.ok(screen.getByText(/none match your settings/));
  const checks = calls.filter((call) => call.url === "/api/discover/availability");
  assert.equal(checks.length, 1);
  assert.deepEqual(checks[0]?.body, { media: "movie", tmdbId: "603" });

  fireEvent.click(await screen.findByRole("button", { name: "Force fetch" }));
  assert.ok(screen.getByText(/Force fetch this release\?/));
  fireEvent.click(screen.getByRole("button", { name: "Confirm override & grab" }));
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url === "/api/discover/fetch" && call.method === "POST"));
  });
  const fetchCall = calls.find((call) => call.url === "/api/discover/fetch");
  assert.deepEqual(fetchCall?.body, {
    media: "movie",
    tmdbId: "603",
    candidate: { indexerId: "site-1", guid: "guid-weak", title: "The.Matrix.1999.GRP" },
    override: true,
    confirm: true,
    dryRun: false,
  });
  assert.ok(await screen.findByText(/Forced fetch recorded as a manual override/));
  assert.ok((await screen.findAllByText(/Added The Matrix to Wanted/)).length >= 1);
});
