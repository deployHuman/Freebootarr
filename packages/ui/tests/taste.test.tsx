import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import TastePage from "../app/taste/page";
import type { GenreCatalogueGroup, TasteResponse } from "../lib/types";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

const SEED_MBID = "27617f1f-2a7b-44df-b345-0aedde68d28a";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

/**
 * A short catalogue: two groups are enough to prove the page renders sections,
 * and `melodic` / `symphonic` / `gothic` are deliberately absent from it — the
 * stored default map names them anyway.
 */
function catalogue(): GenreCatalogueGroup[] {
  return [
    { id: "metal", label: "Metal", genres: ["heavy metal", "power metal", "symphonic metal"] },
    { id: "electronic", label: "Electronic", genres: ["ambient", "techno"] },
  ];
}

function tasteFixture(overrides: Partial<TasteResponse> = {}): TasteResponse {
  return {
    genres: [
      { genre: "melodic", weight: 6, origin: "default" },
      { genre: "symphonic", weight: 6, origin: "default" },
      { genre: "gothic", weight: 5, origin: "default" },
    ],
    seedArtists: [],
    blockedArtists: [],
    extraGenres: [],
    excludeGenres: [],
    genreTopN: 40,
    lookbackDays: 7,
    catalogue: catalogue(),
    ...overrides,
  };
}

function settingsFixture(): Record<string, unknown> {
  return {
    settings: [],
    values: { lookback_days: 7 },
    defaults: { lookback_days: 7 },
    leafKeys: ["lookback_days"],
    actor: "test",
  };
}

/** The shell and the settings read are the same on every test; a test adds its own routes. */
function handlerFor(
  respond: (call: FetchCall) => Response | Promise<Response> | null,
  taste: () => TasteResponse = () => tasteFixture(),
  settings: () => Record<string, unknown> = settingsFixture,
): (call: FetchCall) => Response | Promise<Response> {
  return (call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 1, planned: 0 }, features: [] });
    }
    if (call.method === "GET" && call.url === "/api/settings") return json(settings());
    if (call.method === "GET" && call.url === "/api/taste") return json(taste());

    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/discover/music") return json({ runId: null, generatedAt: null, cards: [] });
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

async function showWeights(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Advanced weights" }));
}

test("the page renders the catalogue and the stored genres it does not contain", async () => {
  stub = installFetch(handlerFor(() => null));

  render(<TastePage />);

  const metal = await screen.findByRole("group", { name: "Metal" });
  const electronic = screen.getByRole("group", { name: "Electronic" });
  assert.ok(within(metal).getByRole("checkbox", { name: "heavy metal" }));
  assert.ok(within(electronic).getByRole("checkbox", { name: "ambient" }));
  assert.equal(within(metal).queryByRole("spinbutton"), null, "the catalogue only browses");

  assert.ok(screen.getByRole("heading", { name: "Selected genres" }));
  assert.equal(screen.queryByRole("spinbutton", { name: "Weight for melodic" }), null);
  await showWeights();
  assert.equal(screen.getByRole("button", { name: "Advanced weights" }).getAttribute("aria-expanded"), "true");
  assert.ok(screen.getByRole("spinbutton", { name: "Weight for melodic" }));
  assert.match(screen.getByText(/1× is neutral/).textContent ?? "", /1× is neutral/);
  fireEvent.change(screen.getByLabelText("Search genres"), { target: { value: "Heavy" } });
  assert.ok(screen.getByRole("checkbox", { name: "heavy metal" }));
  assert.equal(screen.queryByRole("checkbox", { name: "ambient" }), null);

  // The stored map is the whole default, so no save is staged on load.
  const save = screen.getByRole("button", { name: /^Save/ });
  assert.equal(save.hasAttribute("disabled"), true, "nothing is staged on load");
  assertNoForbiddenText();
});

test("the last run shows original cover art and reasons and marks a changed taste", async () => {
  const release = "ab123456-1234-1234-1234-123456789abc";
  stub = installFetch(handlerFor(
    (call) => {
      if (call.url === "/api/discover/music") {
        return json({
          runId: "last-run", generatedAt: "2026-12-13T00:00:00Z", tasteChanged: true,
          cards: [{ subjectId: release, catalogKey: `music:release:${release}`, title: "Test Record",
            score: 8, coverId: release, explanation: "Matched your taste for power metal." }],
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/decisions?")) {
        return json({ decisions: [{
          id: 41, at: "2026-12-13T00:00:00Z", mediaType: "music", subjectKind: "release",
          subjectId: release, subjectName: "Test Record", action: "search", outcome: "published",
          gate: null, reasons: null, quality: null, release: null,
          components: { chart: 0.8, relevance: 1, popularity: 0, radio: 0, recency: 1 },
          score: 2.6, reason: "Matched your taste for power metal.", runId: "last-run",
        }] });
      }
      return null;
    },
    undefined,
    () => ({
      ...settingsFixture(),
      values: {
        lookback_days: 7,
        weights: { chart: 1.5, relevance: 1, popularity: 1, recency: 0.4, radio: 0.2 },
        min_score: 0.15,
      },
    }),
  ));
  render(<TastePage />);

  assert.ok(await screen.findByText(/generated before your latest changes/));
  const card = screen.getByRole("button", { name: "Open Test Record" });
  assert.equal(card.querySelector("img")?.getAttribute("src"), `https://coverartarchive.org/release/${release}/front-500`);
  fireEvent.click(card);
  const drawer = await screen.findByRole("dialog", { name: "Test Record" });
  assert.ok(within(drawer).getByText("Matched your taste for power metal."));
  assert.equal(within(drawer).getByRole("link", { name: "Open music discovery" }).getAttribute("href"), "/discover?media=music");

  // The recommended pick shows the same score-gain breakdown as a stuck one,
  // read from the decision that published it.
  await within(drawer).findByText("Score gains");
  assert.ok(within(drawer).getByText("Taste match"));
  assert.ok(within(drawer).getByText("+1"));
  const decisionCall = stub.calls.find(({ url }) => url.startsWith("/api/decisions?"));
  assert.ok(decisionCall !== undefined);
  const decisionQuery = new URLSearchParams(decisionCall.url.split("?", 2)[1]);
  assert.equal(decisionQuery.get("runId"), "last-run");
  assert.equal(decisionQuery.get("subjectId"), release);
  assert.equal(decisionQuery.get("outcome"), "published");
  assert.equal(stub.calls.some(({ method }) => method !== "GET"), false);
});

test("stuck decisions list every missed release and show the selected item's score gains", async () => {
  const stuck = {
    action: "search",
    mediaType: "music",
    subjectKind: "release",
    quality: null,
    release: null,
    runId: "stuck-run",
    at: "2026-12-21T00:00:00Z",
  } as const;
  const decisions = [
    {
      ...stuck,
      id: 101,
      outcome: "rejected",
      gate: "no_tags",
      subjectId: "deezer:1",
      subjectName: "Untagged Band — Blank",
      score: 0.4,
      components: { chart: 0, popularity: 0, radio: 0, recency: 1, relevance: 0 },
      reason: null,
      reasons: [{ code: "no_tags", severity: "reject", message: "no genre tags to compare with the taste", source: "wanted.music.genre-evidence" }],
    },
    {
      ...stuck,
      id: 102,
      outcome: "rejected",
      gate: "genre_relevance",
      subjectId: "deezer:2",
      subjectName: "Mismatch — Album",
      score: 0.25,
      components: { chart: 0, popularity: 0, radio: 0, recency: 0.625, relevance: 0 },
      reason: null,
      reasons: [{ code: "genre_relevance", severity: "reject", message: "genres jazz, blues match none of the preferred genres", source: "wanted.music.genre-evidence" }],
    },
    {
      ...stuck,
      id: 103,
      outcome: "deferred",
      gate: "superseded",
      subjectId: "deezer:3",
      subjectName: "Lettuce — Rage! (dup)",
      score: 1.8997,
      components: { chart: 1, popularity: 0, radio: 0, recency: 0.999, relevance: 0 },
      reason: null,
      reasons: [{ code: "superseded", severity: "defer", message: "superseded by Lettuce — Rage! (score 1.8998)", source: "wanted:engine" }],
    },
    {
      ...stuck,
      id: 104,
      outcome: "rejected",
      gate: "blocked_subject",
      subjectId: "deezer:4",
      subjectName: "Blocked Artist — Release",
      score: 0.7,
      components: { chart: 0, popularity: 0, radio: 0, recency: 0.5, relevance: 0.5 },
      reason: null,
      reasons: [{ code: "blocked_subject", severity: "reject", message: "artist Blocked Artist is blocked in the taste", source: "wanted.music.blocked-artist" }],
    },
    {
      ...stuck,
      id: 105,
      outcome: "published",
      gate: null,
      subjectId: "deezer:5",
      subjectName: "Pick — Nice",
      score: 1.2,
      components: { chart: 1, popularity: 0, radio: 0, recency: 0.5, relevance: 0 },
      reason: "Scored on chart placement.",
      reasons: null,
    },
  ];
  const scoreSettings = () => ({
    ...settingsFixture(),
    values: {
      lookback_days: 7,
      weights: { chart: 1.5, relevance: 1, popularity: 1, recency: 0.4, radio: 0.2 },
      min_score: 0.15,
    },
    defaults: {
      lookback_days: 7,
      weights: { chart: 1.5, relevance: 1, popularity: 1, recency: 0.4, radio: 0.2 },
      min_score: 0.15,
    },
  });

  stub = installFetch(handlerFor(
    (call) => {
      if (call.method === "GET" && call.url === "/api/discover/music") {
        return json({ runId: "stuck-run", generatedAt: "2026-12-21T00:00:00Z", tasteChanged: false, cards: [] });
      }
      if (call.method === "GET" && call.url.startsWith("/api/decisions?")) {
        return json({ decisions });
      }
      return null;
    },
    () => tasteFixture(),
    scoreSettings,
  ));

  render(<TastePage />);
  fireEvent.click(await screen.findByText("Stuck in this search"));
  await screen.findByText(/4 of 5 decisions got stuck · 1 published/);
  assert.equal(screen.queryByRole("button", { name: /Pick — Nice/ }), null);

  // Highest score first; the first stuck release is selected by default.
  let detail = within(screen.getByRole("region", { name: "Selected stuck release" }));
  assert.ok(detail.getByText("Lettuce — Rage! (dup)"));
  assert.ok(detail.getByText(/superseded by Lettuce — Rage!/));
  assert.ok(detail.getByText("Score gains"));
  assert.ok(detail.getByText("+1.5"));
  assert.ok(detail.getByText("+0.4"));

  fireEvent.click(screen.getByRole("button", { name: /Blocked Artist — Release/ }));
  detail = within(screen.getByRole("region", { name: "Selected stuck release" }));
  assert.ok(await detail.findByText("Taste match"));
  assert.ok(detail.getByText("+0.5"));
  assert.ok(detail.getByText("+0.2"));
  assert.ok(detail.getByText(/artist Blocked Artist is blocked in the taste/));

  fireEvent.click(screen.getByRole("button", { name: "No genre tags (1)" }));
  detail = within(screen.getByRole("region", { name: "Selected stuck release" }));
  assert.ok(await detail.findByText(/no genre tags to compare with the taste/));
  assert.equal(screen.queryByRole("button", { name: /Blocked Artist — Release/ }), null);
  assertNoForbiddenText();
});

test("run search now saves staged gains first and previews fresh recommendations", async () => {
  const oldRelease = "ab123456-1234-1234-1234-123456789abc";
  const freshRelease = "bb123456-1234-1234-1234-123456789abc";
  let tasteState = tasteFixture();
  let feed = {
    runId: "old-run",
    generatedAt: "2026-12-13T00:00:00Z",
    tasteChanged: true,
    cards: [{
      subjectId: oldRelease,
      catalogKey: `music:release:${oldRelease}`,
      title: "Old Pick",
      score: 7,
      coverId: oldRelease,
      explanation: "From the previous gains.",
    }],
  };
  const report = {
    runId: "fresh-run",
    domainId: "music.release",
    mediaType: "music",
    startedAt: "2026-12-21T00:00:00Z",
    finishedAt: "2026-12-21T00:00:01Z",
    durationMs: 1000,
    floor: 5,
    weights: {},
    considered: 42,
    published: 3,
    belowFloor: 4,
    rejected: 10,
    deferred: 2,
    promoted: 0,
    byGate: {},
    byReason: {},
    sources: [],
    errors: [],
    note: null,
  };

  stub = installFetch(handlerFor(
    (call) => {
      if (call.method === "GET" && call.url === "/api/discover/music") {
        return json(feed);
      }
      if (call.method === "PATCH" && call.url === "/api/taste/genres") {
        tasteState = tasteFixture({
          genres: [
            { genre: "melodic", weight: 8, origin: "default" },
            { genre: "symphonic", weight: 6, origin: "default" },
            { genre: "gothic", weight: 5, origin: "default" },
          ],
        });
        return json({ changed: ["preferred_genres"], ...tasteState });
      }
      if (call.method === "POST" && call.url === "/api/wanted/run") {
        feed = {
          runId: "fresh-run",
          generatedAt: "2026-12-21T00:00:00Z",
          tasteChanged: false,
          cards: [{
            subjectId: freshRelease,
            catalogKey: `music:release:${freshRelease}`,
            title: "Fresh Pick",
            score: 9,
            coverId: freshRelease,
            explanation: "Matched your new melodic gain.",
          }],
        };
        return json({ report });
      }
      return null;
    },
    () => tasteState,
  ));

  render(<TastePage />);
  const slider = await screen.findByRole<HTMLInputElement>("slider", { name: "Gain for melodic" });
  fireEvent.change(slider, { target: { value: "8" } });
  await screen.findByText(/Save preferences \(1\)/);

  fireEvent.click(screen.getByRole("button", { name: "Run search now" }));

  await screen.findByText(/Checked 42 releases — 3 recommendations for your current gains/);
  await screen.findByRole("button", { name: "Open Fresh Pick" });
  const writes = stub.calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, url, body }) => ({ method, url, body }));
  assert.deepEqual(writes, [
    {
      method: "PATCH",
      url: "/api/taste/genres",
      body: { genres: { melodic: 8, symphonic: 6, gothic: 5 } },
    },
    {
      method: "POST",
      url: "/api/wanted/run",
      body: { domainId: "music.release", promote: false },
    },
  ]);
  assertNoForbiddenText();
});

test("downloading a recommendation adds it to Wanted and grabs the best release", async () => {
  const release = "ab123456-1234-1234-1234-123456789abc";
  let added = false;
  let wantedBody: unknown = null;
  let acquireBody: unknown = null;
  const wanted = {
    id: "wanted-music-1",
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: release,
    subjectName: "Test Record",
    state: "wanted",
    reason: "Added from music recommendations.",
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
    runId: null,
  };

  stub = installFetch(handlerFor(
    (call) => {
      if (call.method === "GET" && call.url === "/api/discover/music") {
        return json({
          runId: "run-1",
          generatedAt: "2026-12-21T00:00:00Z",
          tasteChanged: false,
          cards: added ? [] : [{
            subjectId: release,
            catalogKey: `music:release:${release}`,
            title: "Test Record",
            score: 8,
            coverId: release,
            explanation: "Matched your taste for power metal.",
          }],
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/decisions?")) {
        return json({ decisions: [] });
      }
      if (call.method === "POST" && call.url === "/api/wanted") {
        wantedBody = call.body;
        added = true;
        return json({ item: wanted, created: true }, 201);
      }
      if (call.method === "POST" && call.url === "/api/wanted/wanted-music-1/acquire") {
        acquireBody = call.body;
        return json({
          report: {
            wired: true,
            runId: "acquire-run-1",
            dryRun: false,
            totals: { processed: 1, grabbed: 1, previewed: 0, noMatch: 0, refused: 0, errors: 0, skipped: 0 },
            items: [{
              wantedId: wanted.id,
              subjectId: release,
              subjectName: "Test Record",
              mediaType: "music",
              outcome: "grabbed",
              reason: null,
              considered: 3,
              approved: 1,
              rejected: 2,
              deferred: 0,
              decisionId: 12,
              grabId: "grab-9",
              release: "Test Record FLAC",
              selected: null,
              candidates: [],
            }],
          },
        });
      }
      return null;
    },
  ));

  render(<TastePage />);
  fireEvent.click(await screen.findByRole("button", { name: "Download Test Record" }));
  const drawer = await screen.findByRole("dialog", { name: "Test Record" });

  await within(drawer).findByText("Downloading Test Record FLAC.");
  assert.equal(within(drawer).getByRole("link", { name: "View in Downloads" }).getAttribute("href"), "/downloads?q=grab-9");
  assert.deepEqual(wantedBody, {
    domainId: "music.release",
    subjectId: release,
    subjectName: "Test Record",
    reason: "Added from music recommendations. Matched your taste for power metal.",
  });
  assert.deepEqual(acquireBody, { dryRun: false, confirm: true });
  assertNoForbiddenText();
});

test("a recommendation with no automatic match opens the manual release search", async () => {
  const release = "ab123456-1234-1234-1234-123456789abc";
  const acquireBodies: unknown[] = [];
  const wanted = {
    id: "wanted-music-1",
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: release,
    subjectName: "Test Record",
    state: "wanted",
    reason: "Added from music recommendations.",
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
    runId: null,
  };

  stub = installFetch(handlerFor(
    (call) => {
      if (call.method === "GET" && call.url === "/api/discover/music") {
        return json({
          runId: "run-1",
          generatedAt: "2026-12-21T00:00:00Z",
          tasteChanged: false,
          cards: [{
            subjectId: release,
            catalogKey: `music:release:${release}`,
            title: "Test Record",
            score: 8,
            coverId: release,
            explanation: "Matched your taste for power metal.",
          }],
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/decisions?")) {
        return json({ decisions: [] });
      }
      if (call.method === "POST" && call.url === "/api/wanted") {
        return json({ item: wanted, created: true }, 201);
      }
      if (call.method === "POST" && call.url === "/api/wanted/wanted-music-1/acquire") {
        acquireBodies.push(call.body);
        const dryRun = (call.body as { dryRun?: boolean }).dryRun === true;
        return json({
          report: {
            wired: true,
            runId: "acquire-run-1",
            dryRun,
            totals: { processed: 1, grabbed: 0, previewed: dryRun ? 1 : 0, noMatch: dryRun ? 0 : 1, refused: 0, errors: 0, skipped: 0 },
            items: [{
              wantedId: wanted.id,
              subjectId: release,
              subjectName: "Test Record",
              mediaType: "music",
              outcome: dryRun ? "preview" : "no_match",
              reason: "no approved candidate",
              considered: 2,
              approved: 0,
              rejected: 2,
              deferred: 0,
              decisionId: null,
              grabId: null,
              release: null,
              selected: null,
              candidates: [],
            }],
          },
        });
      }
      return null;
    },
  ));

  render(<TastePage />);
  fireEvent.click(await screen.findByRole("button", { name: "Download Test Record" }));
  const drawer = await screen.findByRole("dialog", { name: "Test Record" });

  await within(drawer).findByText(/nothing was grabbed automatically: no approved candidate/);
  await within(drawer).findByText(/Searching music sites for “Test Record”/);
  await waitFor(() => assert.equal(acquireBodies.length, 2));
  assert.deepEqual(acquireBodies, [
    { dryRun: false, confirm: true },
    { dryRun: true },
  ]);
  assert.ok(within(drawer).getByRole("region", { name: "Site search for Test Record" }));
  assertNoForbiddenText();
});

test("checking a genre adds a separate weight row; removing it clears the checkbox", async () => {
  stub = installFetch(handlerFor(() => null));

  render(<TastePage />);
  await screen.findByText("power metal");
  await showWeights();

  const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "power metal" });
  assert.equal(checkbox.checked, false);
  assert.equal(screen.queryByRole("spinbutton", { name: "Weight for power metal" }), null);

  fireEvent.click(checkbox);

  assert.equal(checkbox.checked, true);
  const pill = checkbox.closest("label");
  assert.ok(pill !== null);
  assert.match(pill.getAttribute("title") ?? "", /power metal — 1× relative gain/);
  assert.ok(pill.querySelector<HTMLElement>("span[style]") !== null);
  const weight = screen.getByRole<HTMLInputElement>("spinbutton", { name: "Weight for power metal" });
  assert.equal(weight.value, "1");
  const remove = screen.getByRole("button", { name: "Remove power metal" });
  assert.notEqual(weight.closest("label"), remove.closest("label"));

  const save = screen.getByRole("button", { name: /^Save/ });
  assert.equal(save.hasAttribute("disabled"), false);
  assert.match(save.textContent ?? "", /Save preferences \(1\)/);

  fireEvent.click(remove);

  assert.equal(checkbox.checked, false);
  assert.equal(screen.queryByRole("spinbutton", { name: "Weight for power metal" }), null);
  assert.equal(save.hasAttribute("disabled"), true);
  assertNoForbiddenText();
});

test("genre pills and the top-gains chart scale their pillars from the strongest weight", async () => {
  stub = installFetch(handlerFor(
    () => null,
    () => tasteFixture({
      genres: [
        { genre: "heavy metal", weight: 6, origin: "default" },
        { genre: "power metal", weight: 3, origin: "default" },
        { genre: "ambient", weight: 0, origin: "default" },
      ],
    }),
  ));

  render(<TastePage />);

  const top = await screen.findByRole("list", { name: "Top preferences" });
  const items = within(top).getAllByRole("listitem");
  assert.equal(items.length, 2, "zero-weight genres stay out of the top chart");
  assert.match(items[0]?.textContent ?? "", /heavy metal.*6×/);
  assert.match(items[1]?.textContent ?? "", /power metal.*3×/);
  const topBars = top.querySelectorAll<HTMLElement>("span[style]");
  assert.equal(topBars[0]?.style.height, "100%");
  assert.equal(topBars[1]?.style.height, "50%");

  const pillFor = (name: string): HTMLLabelElement => {
    const checkbox = screen.getByRole("checkbox", { name });
    const pill = checkbox.closest("label");
    assert.ok(pill !== null);
    return pill;
  };
  const heavy = pillFor("heavy metal");
  assert.match(heavy.getAttribute("title") ?? "", /6× relative gain/);
  assert.equal(heavy.querySelector<HTMLElement>("span[style]")?.style.height, "100%");
  assert.equal(pillFor("power metal").querySelector<HTMLElement>("span[style]")?.style.height, "50%");
  assert.equal(pillFor("ambient").querySelector<HTMLElement>("span[style]")?.style.height, "0%");
  assertNoForbiddenText();
});

test("editing a weight sends the whole map, unchanged genres included", async () => {
  let sent: unknown = null;
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "PATCH" && call.url === "/api/taste/genres") {
        sent = (call.body as { genres: unknown }).genres;
        return json({ changed: ["preferred_genres"], ...tasteFixture() });
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");
  await showWeights();

  fireEvent.click(screen.getByRole("checkbox", { name: "power metal" }));
  fireEvent.change(screen.getByLabelText("Weight for power metal"), { target: { value: "2.25" } });

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, {
      melodic: 6,
      symphonic: 6,
      gothic: 5,
      "power metal": 2.25,
    }),
  );
  await screen.findByText(/Saved genre weights/);
  assertNoForbiddenText();
});

test("a genre knob stages a gain, drags vertically, and double-click resets it to neutral", async () => {
  let sent: unknown = null;
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "PATCH" && call.url === "/api/taste/genres") {
        sent = (call.body as { genres: unknown }).genres;
        return json({ changed: ["preferred_genres"], ...tasteFixture() });
      }
      return null;
    }),
  );

  render(<TastePage />);
  const slider = await screen.findByRole<HTMLInputElement>("slider", { name: "Gain for melodic" });
  const dial = slider.parentElement;
  assert.ok(dial !== null, "the dial wraps the range input");
  const tile = slider.closest("li");
  assert.ok(tile !== null);
  assert.equal(slider.value, "6");
  assert.equal(slider.getAttribute("aria-valuetext"), "6 times");
  assert.ok(within(tile).getByText("6×"));

  fireEvent.change(slider, { target: { value: "8" } });
  assert.ok(within(tile).getByText("8×"));
  assert.equal(slider.getAttribute("aria-valuetext"), "8 times");

  // 40px up from 6 is +2 on the 0..10 dial.
  fireEvent.pointerDown(dial, { pointerId: 1, button: 0, clientY: 100 });
  fireEvent.pointerMove(dial, { pointerId: 1, clientY: 60 });
  fireEvent.pointerUp(dial, { pointerId: 1 });
  assert.ok(within(tile).getByText("10×"));

  fireEvent.doubleClick(slider);
  assert.ok(within(tile).getByText("1×"));
  assert.equal(slider.value, "1");

  const save = screen.getByRole("button", { name: /^Save/ });
  fireEvent.click(save);
  await waitFor(() =>
    assert.deepEqual(sent, { melodic: 1, symphonic: 6, gothic: 5 }),
  );
  await screen.findByText(/Saved genre weights/);
  assertNoForbiddenText();
});

test("a genre knob follows the server bounds and steps with PageUp and PageDown", async () => {
  stub = installFetch(handlerFor(
    () => null,
    () => tasteFixture({ genres: [{ genre: "melodic", weight: 6, origin: "default" }] }),
    () => ({
      ...settingsFixture(),
      settings: [{ key: "preferred_genres", min: 0, max: 8 }],
    }),
  ));

  render(<TastePage />);
  const slider = await screen.findByRole<HTMLInputElement>("slider", { name: "Gain for melodic" });
  assert.equal(slider.getAttribute("min"), "0");
  assert.equal(slider.getAttribute("max"), "8");

  fireEvent.keyDown(slider, { key: "PageUp" });
  assert.equal(slider.value, "8");
  fireEvent.keyDown(slider, { key: "PageUp" });
  assert.equal(slider.value, "8", "the dial never exceeds the server ceiling");
  fireEvent.keyDown(slider, { key: "PageDown" });
  assert.equal(slider.value, "6");
  assert.equal(stub.calls.some(({ method }) => method !== "GET"), false);
});

test("a stored weight above the dial range stays readable and marks the knob full", async () => {
  stub = installFetch(handlerFor(
    () => null,
    () => tasteFixture({ genres: [{ genre: "melodic", weight: 25, origin: "default" }] }),
  ));

  render(<TastePage />);
  const slider = await screen.findByRole<HTMLInputElement>("slider", { name: "Gain for melodic" });
  const tile = slider.closest("li");
  assert.ok(tile !== null);
  assert.equal(slider.getAttribute("max"), "10");
  assert.equal(slider.value, "10");
  assert.match(slider.getAttribute("aria-valuetext") ?? "", /25 times, above dial range/);
  assert.ok(within(tile).getByText("25×"));
});

test("blank or out-of-range weights block all staged saves until corrected", async () => {
  stub = installFetch(handlerFor(
    (call) => call.method === "PATCH" && call.url === "/api/taste/genres" ? json({}) : null,
    () => tasteFixture(),
    () => ({
      ...settingsFixture(),
      settings: [{ key: "preferred_genres", min: 0, max: 8 }],
    }),
  ));

  render(<TastePage />);
  await showWeights();
  const weight = await screen.findByRole("spinbutton", { name: "Weight for melodic" });
  const save = screen.getByRole("button", { name: /^Save/ });
  fireEvent.change(weight, { target: { value: "7" } });
  assert.equal(save.hasAttribute("disabled"), false);
  for (const value of ["", "9", "-1"]) {
    fireEvent.change(weight, { target: { value } });
    assert.equal(weight.getAttribute("aria-invalid"), "true");
    assert.ok(screen.getByText("Enter a weight from 0 to 8."));
    assert.equal(save.hasAttribute("disabled"), true);
    fireEvent.click(save);
  }
  assert.equal(stub.calls.some(({ method }) => method === "PATCH"), false);

  fireEvent.change(weight, { target: { value: "0" } });
  assert.equal(weight.hasAttribute("aria-invalid"), false);
  fireEvent.click(save);
  await screen.findByText("Saved genre weights.");
  assert.deepEqual(stub.calls.find(({ method }) => method === "PATCH")?.body, {
    genres: { melodic: 0, symphonic: 6, gothic: 5 },
  });
});

test("checking an exclusion restores its stored weight; editing an extra promotes it", async () => {
  stub = installFetch(handlerFor(
    ({ method }) => method === "PATCH" ? json({}) : null,
    () => tasteFixture({ extraGenres: ["ambient"], excludeGenres: ["power metal", "symphonic metal"] }),
    () => ({
      ...settingsFixture(),
      values: { preferred_genres: { "power metal": 4.5, "symphonic metal": 9 } },
    }),
  ));

  render(<TastePage />);
  await showWeights();
  const ambient = await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Weight for ambient" });
  const power = screen.getByRole<HTMLInputElement>("checkbox", { name: "power metal" });
  assert.equal(ambient.value, "1");
  assert.equal(power.checked, false);

  fireEvent.click(power);
  assert.equal(screen.getByRole<HTMLInputElement>("spinbutton", { name: "Weight for power metal" }).value, "4.5");
  fireEvent.change(ambient, { target: { value: "1.25" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

  await screen.findByText("Saved genre weights and lists.");
  assert.deepEqual(stub.calls.filter(({ method }) => method === "PATCH").map(({ url, body }) => ({ url, body })), [
    {
      url: "/api/taste/genres",
      body: {
        genres: { melodic: 6, symphonic: 6, gothic: 5, "power metal": 4.5, "symphonic metal": 9, ambient: 1.25 },
      },
    },
    { url: "/api/taste", body: { extraGenres: [], excludeGenres: ["symphonic metal"] } },
  ]);
});

test("without raw settings, a weight edit cannot delete genres hidden by exclusions", async () => {
  stub = installFetch(handlerFor(
    ({ method }) => method === "PATCH" ? json({}) : null,
    () => tasteFixture({ excludeGenres: ["power metal"] }),
  ));

  render(<TastePage />);
  await showWeights();
  const weight = await screen.findByRole("spinbutton", { name: "Weight for melodic" });
  fireEvent.change(weight, { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  await screen.findByText("Saved genre weights.");
  assert.deepEqual(stub.calls.find(({ method }) => method === "PATCH")?.body, {
    additions: { melodic: 7 },
    removals: [],
  });
});

test("Reset weights uses the settings reset route without patching lists", async () => {
  stub = installFetch(handlerFor(({ method, url }) =>
    method === "DELETE" && url === "/api/settings/preferred_genres" ? json({ reset: true }) : null,
  ));
  render(<TastePage />);
  await showWeights();
  fireEvent.click(await screen.findByRole("button", { name: "Reset weights" }));
  await screen.findByText("Genre weights reset to the server default.");
  assert.deepEqual(stub.calls.filter(({ method }) => method !== "GET").map(({ method, url }) => ({ method, url })), [
    { method: "DELETE", url: "/api/settings/preferred_genres" },
  ]);
});

test("a refused save renders every error path and says nothing was written", async () => {
  const details = [
    { path: "preferred_genres.power metal", message: "weight must be at most 100" },
    { path: "preferred_genres.gothic", message: "weight must be a non-negative finite number" },
  ];

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "PATCH" && call.url === "/api/taste/genres") {
        return json(
          { error: { message: "taste was refused; nothing was written", details } },
          400,
          "Bad Request",
        );
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  fireEvent.click(screen.getByRole("checkbox", { name: "power metal" }));
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

  const note = await screen.findByText(/Nothing was written/);
  const panel = note.closest(".error-note");
  assert.ok(panel !== null, "the refusal renders as an error note");
  for (const detail of details) {
    assert.match(panel.textContent ?? "", new RegExp(detail.path));
    assert.match(panel.textContent ?? "", new RegExp(detail.message));
  }
  assert.ok(screen.queryByText(/^Saved (genre weights|lists)/) === null, "a refused save writes no message");
  assertNoForbiddenText();
});

test("an artist search renders a named hit and Save artist posts the id with its facts", async () => {
  let posted: unknown = null;
  const storedEntry = {
    role: "seed" as const,
    mbid: SEED_MBID,
    name: "Opeth",
    disambiguation: "Swedish progressive metal",
  };
  let state = tasteFixture();

  stub = installFetch(
    handlerFor(
      (call) => {
        if (call.method === "GET" && call.url === "/api/taste/artists?q=opeth") {
          return json({
            provider: "musicbrainz",
            artists: [
              {
                mbid: SEED_MBID,
                name: "Opeth",
                sortName: "Opeth",
                disambiguation: "Swedish progressive metal",
                type: "Group",
                country: "SE",
                area: "Sweden",
                lifeSpan: { begin: "1990", end: null, ended: false },
                score: 100,
                tags: ["progressive metal", "progressive rock"],
                profileUrl: `https://musicbrainz.org/artist/${SEED_MBID}`,
              },
            ],
          });
        }
        if (call.method === "GET" && call.url === "/api/taste/artists/images?q=opeth") {
          return json({
            provider: "deezer",
            images: [
              {
                name: "Opeth",
                url: "https://cdn-images.dzcdn.net/images/artist/opeth/250x250.jpg",
              },
            ],
          });
        }
        if (call.method === "POST" && call.url === "/api/taste/artists") {
          posted = call.body;
          state = tasteFixture({ seedArtists: [storedEntry] });
          return json(
            { added: true, artist: storedEntry, seed_artists: [storedEntry], blocked_artists: [] },
            201,
          );
        }
        return null;
      },
      () => state,
    ),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  fireEvent.change(screen.getByLabelText("Search seed artists"), { target: { value: "opeth" } });
  await screen.findByText("Opeth");

  // The facts that tell same-named artists apart are on the row, not hidden in
  // an id; the portrait arrives from the decoration route.
  assert.ok(screen.getByText("Group · Sweden · from 1990"));
  assert.ok(screen.getByText("Swedish progressive metal"));
  assert.ok(screen.getByText("progressive metal · progressive rock"));
  await waitFor(() =>
    assert.ok(
      document.querySelector('img.artist-avatar[src*="dzcdn.net"]') !== null,
      "the portrait route's answer is attached to the hit",
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Save artist" }));

  await waitFor(() =>
    assert.deepEqual(posted, {
      role: "seed",
      mbid: SEED_MBID,
      name: "Opeth",
      disambiguation: "Swedish progressive metal",
    }),
  );
  await screen.findByText("Added Opeth to saved artists.");

  // The stored row draws from the response's stored name; no second lookup is
  // made for a named entry, which is the point of saving the name.
  assert.equal(
    stub?.calls.some((call) => call.url.startsWith("/api/taste/artists?mbids=")),
    false,
  );
  await screen.findByRole("button", { name: "Open Opeth" });
  assert.ok(screen.getByRole("button", { name: "Remove Opeth" }));
  assertNoForbiddenText();
});

test("an artist search waits for three characters and one quiet keystroke", async () => {
  let searches = 0;
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/taste/artists?q=")) {
        searches += 1;
        return json({ provider: "musicbrainz", artists: [] });
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  const input = screen.getByLabelText("Search seed artists");
  fireEvent.change(input, { target: { value: "op" } });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(searches, 0, "two characters never reach the provider");
  await screen.findByText("Type at least 3 characters to search.");

  // Four keystrokes in a row are one quiet period, not four requests.
  fireEvent.change(input, { target: { value: "ope" } });
  fireEvent.change(input, { target: { value: "opet" } });
  fireEvent.change(input, { target: { value: "opeth" } });
  await waitFor(() => assert.equal(searches, 1));
  assert.ok(
    stub?.calls.some((call) => call.url === "/api/taste/artists?q=opeth"),
    "the settled query is the one sent",
  );
  assert.equal(
    stub?.calls.filter((call) => call.url.includes("/api/taste/artists?q=")).length,
    1,
  );
  assertNoForbiddenText();
});

test("two same-named hits are told apart and the shared portrait stays on the top hit", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/taste/artists?q=linkin%20park") {
        return json({
          provider: "musicbrainz",
          artists: [
            {
              mbid: "f59c5520-5f46-4d2c-b2c4-822eabf53419",
              name: "Linkin Park",
              type: "Group",
              country: "US",
              area: "United States",
              lifeSpan: { begin: "1996", end: null, ended: false },
              disambiguation: "American rock band",
              score: 100,
            },
            {
              mbid: "dd07eac1-d363-4560-9e89-d20b73c65d5a",
              name: "Linkin Park",
              disambiguation: "parody",
              score: 70,
            },
          ],
        });
      }
      if (call.method === "GET" && call.url === "/api/taste/artists/images?q=linkin%20park") {
        return json({
          provider: "deezer",
          images: [
            {
              name: "Linkin Park",
              url: "https://cdn-images.dzcdn.net/images/artist/lp/250x250.jpg",
            },
          ],
        });
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");
  fireEvent.change(screen.getByLabelText("Search seed artists"), {
    target: { value: "linkin park" },
  });

  // The facts do the disambiguating; the portrait is decoration on the hit
  // the provider also ranks first, never a claim that both rows are one act.
  await screen.findByText("Group · United States · from 1996");
  assert.ok(screen.getByText("parody"));
  await waitFor(() =>
    assert.equal(document.querySelectorAll("img.artist-avatar").length, 1),
  );
  const rows = document.querySelectorAll(".artist-result");
  assert.ok(rows[0]?.querySelector("img.artist-avatar") !== null);
  assert.equal(rows[1]?.querySelector("img.artist-avatar"), null);
  assertNoForbiddenText();
});

test("a saved artist without a name resolves once and then draws the stored name", async () => {
  const legacy = { role: "seed" as const, mbid: SEED_MBID, name: null, disambiguation: null };
  const named = {
    role: "seed" as const,
    mbid: SEED_MBID,
    name: "Opeth",
    disambiguation: "Swedish progressive metal",
  };
  let state = tasteFixture({ seedArtists: [legacy] });
  let resolves = 0;

  stub = installFetch(
    handlerFor(
      (call) => {
        if (call.method === "GET" && call.url === `/api/taste/artists?mbids=${SEED_MBID}`) {
          resolves += 1;
          // What the route does: the resolve fills the stored row's facts.
          state = tasteFixture({ seedArtists: [named] });
          return json({ provider: "musicbrainz", artists: [named] });
        }
        return null;
      },
      () => state,
    ),
  );

  render(<TastePage />);
  await screen.findByText("Opeth");
  assert.ok(screen.getByText("Swedish progressive metal"));
  await waitFor(() => assert.equal(resolves, 1), { timeout: 2000 });

  // The reload now serves a named entry, so the resolve path is gone.
  await waitFor(() =>
    assert.ok(
      stub?.calls.filter((call) => call.url.includes("?mbids=")).length === 1,
    ),
  );
  assertNoForbiddenText();
});

test("an unavailable lookup shows the reason and offers no guessed candidate", async () => {
  const reason = "FREEBOOTARR_CONTACT_URL is not set";

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/taste/artists?q=opeth") {
        return json({ provider: "musicbrainz", artists: [], unavailable: reason });
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  fireEvent.change(screen.getByLabelText("Search seed artists"), { target: { value: "opeth" } });

  await screen.findByText(new RegExp(`Artist search is unavailable: ${reason}`));
  assert.equal(screen.queryByLabelText("MusicBrainz id for seed"), null, "no manual id field");
  assert.ok(
    screen.queryByRole("button", { name: "Save artist" }) === null,
    "an unavailable lookup cannot offer a guessed candidate",
  );
  // The lookup is a section of the page, not the page: the rest renders.
  assert.ok(screen.queryByText("power metal") !== null);
  assertNoForbiddenText();
});

test("a provider outage is its reason, not an internal error, and offers no guessed candidate", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/taste/artists?q=linkin") {
        return json(
          {
            error: {
              message: "MusicBrainz is busy for artist (503); it asked to wait",
              details: { kind: "unavailable", retryAfterMs: 1000 },
            },
          },
          503,
          "Service Unavailable",
        );
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  fireEvent.change(screen.getByLabelText("Search seed artists"), { target: { value: "linkin" } });
  await screen.findByText(/MusicBrainz is busy for artist/);

  assert.ok(screen.queryByText("internal error") === null, "a provider outage is not a bug here");
  assert.equal(screen.queryByLabelText("MusicBrainz id for seed"), null, "no manual id field");
  assert.equal(screen.queryByRole("button", { name: "Add id" }), null);
  // The rest of the page is unaffected by one failed lookup.
  assert.ok(screen.queryByText("power metal") !== null);
  assertNoForbiddenText();
});

test("a genre in both the extra and excluded lists is refused with the server's path", async () => {
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "PATCH" && call.url === "/api/taste") {
        sent = call.body;
        return json(
          {
            error: {
              message: "taste was refused; nothing was written",
              details: [{ path: "exclude_genres", message: "doom metal is also an extra genre" }],
            },
          },
          400,
          "Bad Request",
        );
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  fireEvent.change(screen.getByLabelText("Extra genre"), { target: { value: "doom metal" } });
  fireEvent.click(screen.getByRole("button", { name: "Add extra" }));
  fireEvent.change(screen.getByLabelText("Excluded genre"), { target: { value: "doom metal" } });
  fireEvent.click(screen.getByRole("button", { name: "Add exclusion" }));

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  // The contradiction is the server's to refuse: the page stages both lists
  // rather than quietly dropping one of them.
  await waitFor(() =>
    assert.deepEqual(sent, {
      extraGenres: ["doom metal"],
      excludeGenres: ["doom metal"],
    }),
  );

  const note = await screen.findByText(/Nothing was written/);
  const panel = note.closest(".error-note");
  assert.ok(panel !== null, "the refusal renders as an error note");
  assert.match(panel.textContent ?? "", /exclude_genres/);
  assert.match(panel.textContent ?? "", /doom metal is also an extra genre/);
  assertNoForbiddenText();
});

test("an extra genre stages with the lists save", async () => {
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "PATCH" && call.url === "/api/taste") {
        sent = call.body;
        return json({
          changed: ["extra_genres"],
          ...tasteFixture({ extraGenres: ["doom metal"] }),
        });
      }
      return null;
    }),
  );

  render(<TastePage />);
  await screen.findByText("power metal");

  fireEvent.change(screen.getByLabelText("Extra genre"), { target: { value: "Doom Metal" } });
  fireEvent.click(screen.getByRole("button", { name: "Add extra" }));

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() => assert.deepEqual(sent, { extraGenres: ["doom metal"] }));
  await screen.findByText(/Saved lists/);
  assertNoForbiddenText();
});

test("the taste page links to the music quality gate and shows the current gate", async () => {
  stub = installFetch(handlerFor((call) => {
    if (call.method === "GET" && call.url === "/api/media") {
      return json({
        media: [
          {
            mediaType: "music",
            enabled: true,
            acquire: true,
            quality: { profile: "lossless-16", ceiling: "any", cutoff: "none", upgradeAllowed: true },
            domains: ["music.release"],
            library: 0,
            wanted: 0,
            settings: 0,
          },
        ],
        enabled: ["music"],
        count: 1,
      });
    }
    return null;
  }));

  render(<TastePage />);

  assert.ok(await screen.findByText(/Music quality gate: profile lossless-16/));
  assert.equal(
    screen.getByRole("link", { name: "Quality gate settings" }).getAttribute("href"),
    "/settings?scope=music&category=media#setting-media.music.quality.profile",
  );
  assertNoForbiddenText();
});
