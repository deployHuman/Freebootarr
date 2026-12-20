import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import DiscoverPage from "../app/discover/page";
import {
  FIXED_NOW,
  assertNoForbiddenText,
  deferred,
  freezeNow,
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

const DOMAINS = [
  {
    id: "music.release",
    mediaType: "music",
    subjectKind: "release",
    label: "Music releases",
    description: "Albums and EPs that are not owned yet.",
    unit: "release",
    sources: [{ id: "chart", label: "Chart" }],
    sourceCount: 1,
    hasSources: true,
    ownership: "wired",
    note: null,
    counts: { total: 0, byState: {} },
  },
  {
    id: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    label: "Movies",
    description: "Feature films that are not owned yet.",
    unit: "movie",
    sources: [],
    sourceCount: 0,
    hasSources: false,
    ownership: "not wired",
    note: "The metadata provider is not wired yet.",
    counts: { total: 0, byState: {} },
  },
];

const TRANSITIONS = {
  wanted: ["found", "ignored"],
  found: ["grabbed", "ignored"],
  grabbed: ["imported", "ignored"],
  imported: ["ignored"],
  ignored: ["wanted"],
};

function domainsBody(): Record<string, unknown> {
  return {
    domains: DOMAINS,
    states: ["wanted", "found", "grabbed", "imported", "ignored"],
    transitions: TRANSITIONS,
    actor: "test",
  };
}

const ITEM = {
  id: "w1",
  domainId: "music.release",
  mediaType: "music",
  subjectKind: "release",
  subjectId: "rel-1",
  subjectName: "An Album",
  state: "found",
  reason: null,
  createdAt: NOW,
  updatedAt: new Date(FIXED_NOW - 5 * 60_000).toISOString(),
  runId: "run-0",
};

function mediaBody(domains = DOMAINS) {
  return {
    enabled: domains.filter((domain) => !("enabled" in domain) || domain.enabled !== false).map((domain) => domain.mediaType),
    media: domains.map((domain) => ({ ...domain, wanted: domain.counts.total, domains: [domain.id] })),
  };
}

function renderWanted(media = "music") {
  window.history.replaceState(null, "", `/discover?view=wanted&media=${media}`);
  return render(<DiscoverPage />);
}

async function openTools() {
  fireEvent.click(await screen.findByText("Discovery tools"));
}

function baseHandler(respond: (call: FetchCall) => Response | Promise<Response> | null) {
  return (call: FetchCall): Response | Promise<Response> => {
    if (call.url === "/api/overview") return json(overviewFixture());
    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/wanted/domains") return json(domainsBody());
    if (call.url === "/api/media") return json(mediaBody());
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({ items: [ITEM] });
    }
    if (call.url.startsWith("/api/wanted?domainId=movie.feature")) {
      return json({ items: [] });
    }
    if (call.url.startsWith("/api/decisions?")) return json({ decisions: [] });
    if (call.url.startsWith("/api/discover/details?")) {
      return json({
        title: "A Show", year: 2020, overview: "A show synopsis.", genres: ["Drama"],
        runtimeMinutes: null, cast: [], imdbId: null, ratings: [], ratingsWarning: null,
      });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

test("an older wanted music entry shows recorded signals rather than its raw promotion UUID", async () => {
  const legacy = { ...ITEM, reason: `promoted by discovery run ${ITEM.runId}` };
  stub = installFetch(baseHandler((call) => {
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/wanted") return json({ items: [legacy] });
    if (url.pathname !== "/api/decisions") return null;
    assert.equal(url.searchParams.get("runId"), ITEM.runId);
    assert.equal(url.searchParams.get("subjectId"), ITEM.subjectId);
    return json({ decisions: [{ reason: null, components: { relevance: 0.7, radio: 0.5 } }] });
  }));
  renderWanted();
  fireEvent.click(await screen.findByRole("button", { name: "Open An Album" }));
  const drawer = within(screen.getByRole("dialog"));
  assert.ok(await drawer.findByText(/recorded relevance and airplay signals/));
  assert.equal(drawer.queryByText(legacy.reason), null);
});

test("a disabled media domain explains why discovery and manual add are blocked", async () => {
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/wanted/domains") {
      return json({
        ...domainsBody(),
        domains: DOMAINS.map((domain) => ({
          ...domain,
          enabled: domain.id !== "music.release",
        })),
      });
    }
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({ items: [ITEM] });
    }
    return null;
  }));

  renderWanted();

  assert.ok(await screen.findByText(/media\.music\.enabled/));
  await openTools();
  fireEvent.click(await screen.findByText("Add manually"));
  const run = screen.getByRole("button", { name: "Run dry" });
  const add = screen.getByRole("button", { name: "Add", exact: true });
  assert.equal(run.hasAttribute("disabled"), true);
  assert.equal(add.hasAttribute("disabled"), true);
});

test("a domain without sources says so instead of offering a run", async () => {
  stub = installFetch(baseHandler(() => null));

  renderWanted();

  const views = within(await screen.findByRole("group", { name: "Discover media" }));
  await views.findByRole("button", { name: /^Music/, pressed: true });
  const movies = views.getByRole("button", { name: "Movies", pressed: false });
  fireEvent.click(movies);
  await openTools();

  assert.ok(await screen.findByText("No sources yet"));
  assert.ok(screen.getByText("The metadata provider is not wired yet."));
  assert.ok(screen.getByText("none yet"));
  assert.equal(screen.queryByRole("button", { name: /^Run/ }), null);

  assertNoForbiddenText();
});

test("switching domains does not expose the previous domain's actionable rows", async () => {
  const movies = deferred<Response>();
  stub = installFetch(baseHandler((call) =>
    call.url.startsWith("/api/wanted?domainId=movie.feature") ? movies.promise : null,
  ));
  renderWanted();
  const items = await screen.findByRole("region", { name: "Wanted items: Music releases" });
  assert.ok(within(items).getByText("An Album"));
  const lists = within(screen.getByRole("group", { name: "Discover media" }));
  assert.ok(lists.getByRole("button", { name: "Music", pressed: true }));

  fireEvent.click(lists.getByRole("button", { name: "Movies", pressed: false }));
  assert.ok(lists.getByRole("button", { name: "Movies", pressed: true }));
  assert.equal(screen.queryByText("An Album"), null);
  assert.equal(screen.queryByRole("button", { name: "Apply" }), null);
  movies.resolve(json({ error: { message: "movies could not be loaded" } }, 500));
  await screen.findByText("movies could not be loaded");
  assert.equal(screen.queryByText("An Album"), null);
});

test("a wanted row offers Pause and Resume instead of a manual status editor", async () => {
  let item = ITEM;
  const sent: unknown[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({ items: [item] });
    }
    if (call.url === "/api/wanted/w1/state" && call.method === "POST") {
      sent.push(call.body);
      item = { ...item, state: (call.body as { state: string }).state };
      return json({ item });
    }
    return null;
  }));
  renderWanted();
  fireEvent.click(await screen.findByRole("button", { name: "Open An Album" }));

  assert.equal(screen.queryByRole("combobox", { name: /Change state/ }), null);
  assert.equal(screen.queryByText("Set status to"), null);
  assert.equal(screen.queryByLabelText(/Reason for/), null);
  fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
  await waitFor(() => assert.deepEqual(sent, [{ state: "ignored" }]));
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  await waitFor(() =>
    assert.deepEqual(sent, [{ state: "ignored" }, { state: "wanted" }]),
  );
});

test("a wanted item shows why nothing qualified and searches and grabs a chosen release inline", async () => {
  const movie = {
    ...ITEM,
    id: "wanted-ebenezer",
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1567605",
    subjectName: "Ebenezer (2026)",
    state: "wanted",
    status: {
      phase: "no-qualifying",
      summary: "Searched — 9 releases found, but none met your quality settings.",
      detail: "no candidate was approved (9 evaluated)",
      lastSearchedAt: NOW,
      considered: 9,
      approved: 0,
      rejected: 9,
      deferred: 0,
      reasons: [
        { gate: "quality_unknown", message: "quality could not be determined from the candidate", count: 8 },
        {
          gate: "quality_not_allowed",
          message: "quality rank 8 (WEB 1080p) is below the movie quality profile floor rank 10",
          count: 1,
        },
      ],
      decisionId: null,
      grabId: null,
      grabState: null,
      nextRetryAt: null,
    },
  };
  const sent: { url: string; body: unknown }[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url.startsWith("/api/wanted?domainId=movie.feature")) {
      return json({ items: [movie] });
    }
    if (call.url === "/api/wanted/wanted-ebenezer/acquire" && call.method === "POST") {
      sent.push({ url: call.url, body: call.body });
      return json({
        report: {
          wired: true,
          runId: "run-preview",
          dryRun: true,
          totals: { processed: 1, grabbed: 0, previewed: 1, noMatch: 0, refused: 0, errors: 0, skipped: 0 },
          items: [
            {
              wantedId: "wanted-ebenezer",
              subjectId: "tmdb:1567605",
              subjectName: "Ebenezer (2026)",
              mediaType: "movie",
              outcome: "preview",
              reason: "no approved candidate",
              considered: 2,
              approved: 0,
              rejected: 2,
              deferred: 0,
              decisionId: null,
              grabId: null,
              release: null,
              selected: null,
              candidates: [
                {
                  indexerId: "torrentleech-torrentleech",
                  indexerName: "TorrentLeech",
                  guid: "guid-weak",
                  infoHash: "b".repeat(40),
                  title: "Ebenezer.2026.GRP",
                  sizeBytes: 2_000_000_000,
                  seeders: 1,
                  quality: {},
                  rating: { raterId: "movie.quality", raterVersion: 1, rank: -1, label: "unknown" },
                  outcome: "rejected",
                  gate: "quality_unknown",
                  reason: "quality could not be determined from the candidate",
                  grabbed: null,
                  inClient: false,
                },
              ],
            },
          ],
        },
      });
    }
    if (call.url === "/api/wanted/wanted-ebenezer/grab" && call.method === "POST") {
      sent.push({ url: call.url, body: call.body });
      return json(
        {
          dryRun: false,
          decisionId: 77,
          overrideUsed: true,
          preview: {
            title: "Ebenezer.2026.GRP",
            qualityLabel: "unknown",
            approved: false,
            overrideRequired: true,
            gate: "quality_unknown",
            reason: "quality could not be determined from the candidate",
            grabbed: null,
            inClient: false,
          },
          grab: {
            id: "grab-9",
            state: "sent",
            clientId: "qb",
            clientItemId: "qb-item-9",
            endReason: null,
            decisionId: 77,
          },
        },
        201,
      );
    }
    return null;
  }));
  renderWanted("movie");

  const tile = await screen.findByRole("button", { name: "Open Ebenezer (2026)" });
  assert.match(tile.textContent ?? "", /none met your quality settings/);
  fireEvent.click(tile);
  const drawer = within(screen.getByRole("dialog"));
  assert.ok(await drawer.findByText("No qualifying release"));
  assert.ok(drawer.getAllByText(/9 releases found, but none met your quality settings/).length > 0);
  assert.ok(drawer.getByText(/quality could not be determined from the candidate \(×8\)/));
  assert.ok(drawer.getByText(/below the movie quality profile floor rank 10/));

  fireEvent.click(drawer.getByRole("button", { name: "Find release" }));
  await drawer.findByText("Ebenezer.2026.GRP");
  await waitFor(() =>
    assert.deepEqual(sent[0], {
      url: "/api/wanted/wanted-ebenezer/acquire",
      body: { dryRun: true },
    }),
  );
  assert.ok(drawer.getByText(/nothing new matches your settings/));
  assert.ok(drawer.getByText("Review 1 rejected release"));
  assert.ok(drawer.getByText("Quality unknown"));
  assert.ok(drawer.getByText(/TorrentLeech/));
  assert.ok(drawer.getByText(/1 seeder/));
  assert.equal(drawer.queryByText(/torrentleech-torrentleech/), null);
  assert.equal(drawer.queryByText("quality_unknown"), null);
  assert.equal(drawer.queryByText("unknown"), null);

  fireEvent.click(drawer.getByRole("button", { name: "Grab anyway" }));
  assert.match(drawer.getByText(/Grab anyway\?/).textContent ?? "", /override/);
  fireEvent.click(drawer.getByRole("button", { name: "Confirm override & grab" }));
  await drawer.findByText("Sent");
  assert.equal(drawer.getByRole("link", { name: "View in Downloads" }).getAttribute("href"), "/downloads?q=grab-9");
  assert.deepEqual(sent[1], {
    url: "/api/wanted/wanted-ebenezer/grab",
    body: {
      candidate: {
        indexerId: "torrentleech-torrentleech",
        guid: "guid-weak",
        title: "Ebenezer.2026.GRP",
      },
      override: true,
      confirm: true,
    },
  });
  assertNoForbiddenText();
});

test("a release already grabbed or already in the client is shown as such without a Grab button", async () => {
  const movie = {
    ...ITEM,
    id: "wanted-ebenezer",
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1567605",
    subjectName: "Ebenezer (2026)",
    state: "wanted",
  };
  stub = installFetch(baseHandler((call) => {
    if (call.url.startsWith("/api/wanted?domainId=movie.feature")) {
      return json({ items: [movie] });
    }
    if (call.url === "/api/wanted/wanted-ebenezer/acquire" && call.method === "POST") {
      const base = {
        indexerId: "torrentleech-torrentleech",
        indexerName: "TorrentLeech",
        quality: {},
        sizeBytes: 4_000_000_000,
        seeders: 50,
        rating: { raterId: "movie.quality", raterVersion: 1, rank: 10, label: "Blu-ray 1080p" },
        outcome: "approved",
        gate: null,
        reason: null,
        grabbed: null,
        inClient: false,
      };
      return json({
        report: {
          wired: true,
          runId: "run-3",
          dryRun: true,
          totals: { processed: 1, grabbed: 0, previewed: 1, noMatch: 0, refused: 0, errors: 0, skipped: 0 },
          items: [
            {
              wantedId: "wanted-ebenezer",
              subjectId: "tmdb:1567605",
              subjectName: "Ebenezer (2026)",
              mediaType: "movie",
              outcome: "preview",
              reason: "would grab",
              considered: 2,
              approved: 2,
              rejected: 0,
              deferred: 0,
              decisionId: null,
              grabId: null,
              release: null,
              selected: null,
              candidates: [
                {
                  ...base,
                  guid: "guid-old",
                  infoHash: "c".repeat(40),
                  title: "Ebenezer.2026.Old.Grab",
                  grabbed: { grabId: "grab-old", state: "finished", clientId: "qb" },
                },
                {
                  ...base,
                  guid: "guid-client",
                  infoHash: "d".repeat(40),
                  title: "Ebenezer.2026.In.Client",
                  inClient: true,
                },
              ],
            },
          ],
        },
      });
    }
    return null;
  }));
  renderWanted("movie");

  fireEvent.click(await screen.findByRole("button", { name: "Open Ebenezer (2026)" }));
  const drawer = within(screen.getByRole("dialog"));
  fireEvent.click(drawer.getByRole("button", { name: "Find release" }));
  await drawer.findByText("Ebenezer.2026.Old.Grab");
  assert.ok(drawer.getByText(/nothing new matches your settings · 2 already grabbed/));
  assert.ok(drawer.getByText("Already downloaded"));
  assert.ok(drawer.getByText("Already in download client"));
  assert.equal(drawer.queryByRole("button", { name: "Grab" }), null);
  const links = drawer.getAllByRole("link", { name: "View in Downloads" });
  assert.deepEqual(
    links.map((link) => link.getAttribute("href")),
    [
      "/downloads?q=grab-old",
      "/downloads?view=clients&q=Ebenezer.2026.In.Client",
    ],
  );
  assertNoForbiddenText();
});

test("a wanted item can be switched to the best quality override", async () => {
  let item: Record<string, unknown> = ITEM;
  const sent: unknown[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url.startsWith("/api/wanted?domainId=music.release")) return json({ items: [item] });
    if (call.url === "/api/wanted/w1/quality" && call.method === "POST") {
      sent.push(call.body);
      const body = call.body as { quality: string };
      if (body.quality === "best") {
        item = { ...item, quality: "best" };
      } else {
        const next = { ...item };
        delete next.quality;
        item = next;
      }
      return json({ item });
    }
    return null;
  }));
  renderWanted();
  fireEvent.click(await screen.findByRole("button", { name: "Open An Album" }));

  fireEvent.click(await screen.findByRole("button", { name: "Fetch best quality" }));
  await waitFor(() => assert.deepEqual(sent, [{ quality: "best" }]));
  fireEvent.click(await screen.findByRole("button", { name: "Use media quality gate" }));
  await waitFor(() => assert.deepEqual(sent, [{ quality: "best" }, { quality: "default" }]));
});

test("a run response renders the counts, the gate breakdown and the wanted row", async () => {
  const pending = deferred<Response>();
  const restoreNow = freezeNow();
  let sent: unknown = null;

  try {
    stub = installFetch(
      baseHandler((call) => {
        if (call.method === "POST" && call.url === "/api/wanted/run") {
          sent = call.body;
          return pending.promise;
        }
        return null;
      }),
    );

    renderWanted();
    await openTools();

    const run = await screen.findByRole("button", { name: "Run dry" });
    await waitFor(() => assert.equal(run.hasAttribute("disabled"), false));
    fireEvent.click(run);

    await waitFor(() => assert.match(run.textContent ?? "", /Running/));
    assert.equal(run.hasAttribute("disabled"), true, "a run in flight locks the button");
    await waitFor(() =>
      assert.deepEqual(sent, {
        domainId: "music.release",
        promote: false,
        sources: ["chart"],
      }),
    );

    pending.resolve(
      json({
        report: {
          runId: "run-123",
          domainId: "music.release",
          mediaType: "music",
          startedAt: NOW,
          finishedAt: NOW,
          durationMs: 120,
          floor: 0.5,
          weights: { quality: 0.4 },
          considered: 9,
          published: 3,
          belowFloor: 2,
          rejected: 3,
          deferred: 1,
          promoted: 0,
          byGate: { quality_unknown: 2, language_not_allowed: 1 },
          byReason: {},
          sources: [],
          errors: [],
          note: null,
        },
      }),
    );

    await screen.findByText("Last run");

    const considered = screen.getByText("Considered").closest(".stat");
    assert.ok(considered !== null);
    assert.match(considered.textContent ?? "", /9/);

    const rejected = screen.getByText("Rejected").closest(".stat");
    assert.ok(rejected !== null);
    assert.match(rejected.textContent ?? "", /3/);

    const gate = screen.getByText("quality_unknown · 2");
    assert.match(gate.className, /\bbadge\b/);
    assert.ok(screen.getByText("language_not_allowed · 1"));
    assert.ok(screen.getByText("120 ms"));

    const itemRow = screen.getByText("An Album").closest("article");
    assert.ok(itemRow !== null);
    assert.ok(within(itemRow).getByText("5m ago"));
    const stateBadge = within(itemRow).getByText("found");
    assert.match(stateBadge.className, /\bbadge\b/);

    assertNoForbiddenText();
  } finally {
    restoreNow();
  }
});

test("the quality gate, acquisition warning and All wanted view are available", async () => {
  const gated = DOMAINS.map((domain) =>
    domain.id === "music.release"
      ? {
          ...domain,
          acquire: false,
          quality: { profile: "lossless-16", ceiling: "any", cutoff: "lossless-24", upgradeAllowed: true },
          counts: { total: 1, byState: { wanted: 1 } },
        }
      : domain,
  );
  const allItems = [
    ITEM,
    {
      ...ITEM,
      id: "w2",
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      subjectName: "A Film",
      state: "wanted",
    },
  ];
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/media") return json(mediaBody(gated));
    if (call.url === "/api/wanted/domains") {
      return json({ ...domainsBody(), domains: gated });
    }
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({ items: [ITEM] });
    }
    if (call.url.includes("presentation=discover")) return json({ items: allItems });
    return null;
  }));

  renderWanted();
  await screen.findByText("An Album");

  assert.ok(screen.getByText(/Auto-download is off for Music/));
  assert.match(document.body.textContent ?? "", /Music quality gate: profile lossless-16/);
  assert.equal(
    screen.getByRole("link", { name: "Quality gate settings" }).getAttribute("href"),
    "/settings?scope=music&category=media#setting-media.music.quality.profile",
  );
  assert.equal(
    screen.getByRole("link", { name: "Turn on auto-download" }).getAttribute("href"),
    "/settings?scope=music&category=media#setting-media.music.acquire",
  );

  const lists = within(screen.getByRole("group", { name: "Discover media" }));
  fireEvent.click(lists.getByRole("button", { name: "All media" }));
  const all = await screen.findByRole("region", { name: "All wanted items" });
  assert.ok(within(all).getByText("An Album"));
  assert.ok(within(all).getByText("A Film"));
  assertNoForbiddenText();
});

test("a unified link opens Wanted with the requested media", async () => {
  stub = installFetch(baseHandler(() => null));
  renderWanted("movie");
  const lists = within(await screen.findByRole("group", { name: "Discover media" }));
  assert.ok(await lists.findByRole("button", { name: "Movies", pressed: true }));
  assert.equal(screen.queryByText("An Album"), null);
  assertNoForbiddenText();
});

test("Wanted shows one TV cover, but keeps selection and details at the season level", async () => {
  const series = {
    ...ITEM,
    mediaType: "tv",
    domainId: "tv.episode",
    subjectKind: "episode",
    catalogKey: "tv:series:tmdb:1399",
    title: "A Show",
    hasPoster: true,
  };
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/media") return json({ enabled: ["tv"], media: [] });
    if (call.url === "/api/wanted/domains") {
      return json({ ...domainsBody(), domains: [{ ...DOMAINS[1], id: "tv.episode", mediaType: "tv", label: "TV" }] });
    }
    if (call.url.startsWith("/api/wanted?domainId=tv.episode")) {
      return json({
        items: [
          {
            ...series,
            id: "s1",
            state: "wanted",
            subjectId: "tmdb:1399:s1",
            subjectName: "A Show S1",
            reason: "forward tracking",
            reasonCode: "forward-tracking",
          },
          {
            ...series,
            id: "s2",
            state: "wanted",
            subjectId: "tmdb:1399:s2",
            subjectName: "A Show S2",
            reason: "missing season",
            reasonCode: "missing-season",
          },
        ],
      });
    }
    return null;
  }));
  renderWanted("tv");
  const tile = await screen.findByRole("button", { name: "Open A Show" });
  assert.equal(tile.querySelector("img")?.getAttribute("src"), "/api/artwork/tv%3Aseries%3Atmdb%3A1399/poster");
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select A Show" }));
  assert.ok(screen.getByText("2 selected"));
  fireEvent.click(tile);
  const dialog = screen.getByRole("dialog");
  const drawer = within(dialog);
  assert.ok(drawer.getByRole("heading", { name: "Wanted seasons (2)" }));
  assert.equal(drawer.getAllByText(/Added automatically by series tracking/).length, 2);
  assert.equal(drawer.getAllByText(/Waiting for a matching release/).length, 2);
  assert.equal(drawer.getAllByRole("button", { name: "Pause" }).length, 2);
  assert.equal(drawer.queryByRole("combobox", { name: /Change state/ }), null);
  assert.ok(dialog.querySelector('[aria-label="Wanted entry for A Show S1"] img'));
  fireEvent.keyDown(drawer.getByRole("button", { name: "Close" }), { key: "Escape" });
  assert.equal(screen.queryByRole("dialog"), null);
});

test("a domain tab hides the redundant media badge and All wanted keeps it", async () => {
  stub = installFetch(baseHandler((call) =>
    call.url.includes("presentation=discover") ? json({ items: [ITEM] }) : null,
  ));

  renderWanted();
  const domainRow = (await screen.findByText("An Album")).closest("article");
  assert.ok(domainRow !== null);
  assert.equal(within(domainRow).queryByText("music"), null, "the active tab already names the media type");
  assert.equal(within(domainRow).queryByText("music.release"), null);

  const lists = within(screen.getByRole("group", { name: "Discover media" }));
  fireEvent.click(lists.getByRole("button", { name: "All media" }));
  const all = await screen.findByRole("region", { name: "All wanted items" });
  const allRow = within(all).getByText("An Album").closest("article");
  assert.ok(allRow !== null);
  assert.ok(within(allRow).getByText(/Music ·/));
});

test("bulk pause previews, confirms and applies the selected rows", async () => {
  const bodies: unknown[] = [];
  const confirmations: string[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/wanted/domains") {
      return json({
        ...domainsBody(),
        domains: DOMAINS.map((domain) =>
          domain.id === "music.release"
            ? { ...domain, counts: { total: 2, byState: { wanted: 2 } } }
            : domain,
        ),
      });
    }
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({
        items: [ITEM, { ...ITEM, id: "w2", subjectId: "rel-2", subjectName: "Second Album" }],
        page: { limit: 100, offset: 0, returned: 2, total: 2 },
      });
    }
    if (call.url === "/api/wanted/bulk" && call.method === "POST") {
      bodies.push(call.body);
      const body = call.body as { action: string; state?: string; dryRun: boolean };
      return json({
        report: {
          dryRun: body.dryRun,
          action: body.action,
          state: body.state ?? null,
          matched: 1,
          changed: 1,
          unchanged: 0,
          refused: 0,
          changedIds: ["w1"],
          refusals: [],
        },
      });
    }
    return null;
  }));
  const confirm = window.confirm.bind(window);
  window.confirm = (text) => {
    confirmations.push(text ?? "");
    return true;
  };
  try {
    renderWanted();
    await screen.findByText("An Album");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select An Album" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause (ignore)" }));

    assert.ok(await screen.findByText("Paused 1 wanted item."));
    assert.deepEqual(bodies, [
      { action: "state", state: "ignored", ids: ["w1"], dryRun: true },
      { action: "state", state: "ignored", ids: ["w1"], dryRun: false },
    ]);
    assert.match(confirmations[0] ?? "", /Pause \(ignore\) 1 wanted item/);
    assert.equal(screen.queryByRole("button", { name: "Pause (ignore)" }), null);
    assertNoForbiddenText();
  } finally {
    window.confirm = confirm;
  }
});

test("select all matching previews the filter and applies only confirmed ids", async () => {
  const bodies: unknown[] = [];
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/wanted/domains") return json(domainsBody());
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({
        items: [ITEM],
        page: { limit: 100, offset: 0, returned: 1, total: 500 },
      });
    }
    if (call.url === "/api/wanted/bulk" && call.method === "POST") {
      bodies.push(call.body);
      const body = call.body as { action: string; dryRun: boolean };
      return json({
        report: {
          dryRun: body.dryRun,
          action: body.action,
          state: null,
          matched: body.dryRun ? 500 : 1,
          changed: 1,
          unchanged: body.dryRun ? 499 : 0,
          refused: 0,
          changedIds: ["w1"],
          refusals: [],
        },
      });
    }
    return null;
  }));
  const confirm = window.confirm.bind(window);
  window.confirm = () => true;
  try {
    renderWanted();
    await screen.findByText("An Album");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByText("Select shown", { selector: "label" }));
    assert.ok(screen.getByRole<HTMLInputElement>("checkbox", { name: "Select shown" }).checked);
    fireEvent.click(screen.getByRole("button", { name: "Select all 500 matching" }));
    assert.ok(screen.getByText("All 500 matching selected"));
    fireEvent.click(screen.getByRole("button", { name: "Delete selected" }));

    assert.ok(await screen.findByText("Deleted 1 wanted item."));
    assert.deepEqual(bodies, [
      { action: "delete", filter: { domainId: "music.release", scope: "active" }, dryRun: true },
      { action: "delete", ids: ["w1"], dryRun: false },
    ]);
    assertNoForbiddenText();
  } finally {
    window.confirm = confirm;
  }
});

test("a refused bulk preview shows the refusal without asking to apply", async () => {
  const bodies: unknown[] = [];
  let asked = 0;
  stub = installFetch(baseHandler((call) => {
    if (call.url === "/api/wanted/domains") return json(domainsBody());
    if (call.url.startsWith("/api/wanted?domainId=music.release")) {
      return json({ items: [ITEM] });
    }
    if (call.url === "/api/wanted/bulk" && call.method === "POST") {
      bodies.push(call.body);
      return json({
        report: {
          dryRun: true,
          action: "state",
          state: "wanted",
          matched: 1,
          changed: 0,
          unchanged: 0,
          refused: 1,
          changedIds: [],
          refusals: [
            {
              id: "w1",
              code: "invalid-transition",
              message: "cannot move wanted item w1 from grabbed to wanted",
            },
          ],
        },
      });
    }
    return null;
  }));
  const confirm = window.confirm.bind(window);
  window.confirm = () => {
    asked += 1;
    return true;
  };
  try {
    renderWanted();
    await screen.findByText("An Album");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select An Album" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore to wanted" }));

    assert.ok(await screen.findByText(/Nothing to change: 1 refused/));
    assert.match(document.body.textContent ?? "", /from grabbed to wanted/);
    assert.equal(bodies.length, 1, "only the preview was sent");
    assert.equal(asked, 0);
    assertNoForbiddenText();
  } finally {
    window.confirm = confirm;
  }
});

test("a card with an existing finished download says so instead of only showing the duplicate refusal", async () => {
  const movie = {
    ...ITEM,
    id: "wanted-ebenezer",
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1567605",
    subjectName: "Ebenezer (2026)",
    state: "wanted",
    reason: "wanted from Discover",
    reasonCode: "discover",
    status: {
      phase: "import-blocked",
      summary:
        "Already downloaded — needs manual import.",
      detail:
        "A later grab attempt was refused because the client already holds this release. Import the finished download manually, or remove it from the client and grab again.",
      lastSearchedAt: NOW,
      considered: 9,
      approved: 0,
      rejected: 9,
      deferred: 0,
      reasons: [],
      decisionId: 12098,
      grabId: "grab-e0484203",
      grabState: "finished",
      nextRetryAt: null,
    },
  };
  stub = installFetch(baseHandler((call) =>
    call.url.startsWith("/api/wanted?domainId=movie.feature") ? json({ items: [movie] }) : null,
  ));
  renderWanted("movie");
  fireEvent.click(await screen.findByRole("button", { name: "Open Ebenezer (2026)" }));
  const drawer = within(screen.getByRole("dialog"));
  assert.ok((await drawer.findAllByText(/Already downloaded — needs manual import\./)).length > 0);
  assert.ok(drawer.getByText("Import blocked"));
  assert.equal(drawer.queryByText(/Waiting for a matching release/), null);
  assert.ok(drawer.getByText(/Added from Discover/));
  assertNoForbiddenText();
});


test("Wanted defaults to in-progress items and offers history and individual states", async () => {
  const calls: FetchCall[] = [];
  stub = installFetch(baseHandler((call) => {
    calls.push(call);
    const url = new URL(call.url, "http://localhost");
    if (url.pathname === "/api/wanted") {
      const scope = url.searchParams.get("scope");
      const state = url.searchParams.get("state");
      if (scope === "history") {
        return json({
          items: [{ ...ITEM, id: "old", subjectId: "old", subjectName: "Old Import", state: "imported" }],
          page: { limit: 100, offset: 0, returned: 1, total: 1 },
        });
      }
      if (state === "imported") {
        return json({
          items: [{ ...ITEM, id: "old", subjectId: "old", subjectName: "Old Import", state: "imported" }],
          page: { limit: 100, offset: 0, returned: 1, total: 1 },
        });
      }
      return json({
        items: [ITEM],
        page: { limit: 100, offset: 0, returned: 1, total: 1 },
      });
    }
    return null;
  }));

  renderWanted();
  await screen.findByText("An Album");
  const firstList = calls.find((call) => call.url.startsWith("/api/wanted?domainId=music.release"));
  assert.match(firstList?.url ?? "", /scope=active/);
  assert.ok(screen.getByText("1 in progress"));
  const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "State" });
  assert.equal(select.value, "active");
  assert.ok(within(select).getByRole("option", { name: "In progress" }));
  assert.ok(within(select).getByRole("option", { name: "History" }));
  assert.ok(within(select).getByRole("option", { name: "All states" }));

  fireEvent.change(select, { target: { value: "history" } });
  assert.ok(await screen.findByText("Old Import"));
  const historyList = calls.filter((call) =>
    call.url.startsWith("/api/wanted?domainId=music.release"),
  ).at(-1);
  assert.match(historyList?.url ?? "", /scope=history/);
  assert.ok(screen.getByText("1 finished or paused"));

  fireEvent.change(select, { target: { value: "imported" } });
  await waitFor(() => {
    assert.ok(calls.some((call) => call.url.includes("state=imported")));
  });
});
