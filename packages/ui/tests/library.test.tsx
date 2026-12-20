import "./dom";

import React from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import LibraryPage from "../app/library/page";
import { LibraryFiles } from "../components/library/LibraryFiles";
import type { Decision, LibraryRow, LibraryStats } from "../lib/types";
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

const ABBEY: LibraryRow = {
  id: 1,
  recordedAt: "2026-12-03T10:00:00.000Z",
  decidedAt: "2026-12-03T09:59:00.000Z",
  decisionId: 41,
  mediaType: "music",
  subjectKind: "release-group",
  subjectId: "rg-abbey",
  subjectName: "Abbey Road",
  path: "/library/music/The Beatles/Abbey Road",
  sizeBytes: 912_345_678,
  placedHow: "link",
  quality: { raterId: "music-quality", raterVersion: 2, rank: 9, label: "flac-24" },
};

const ARRIVAL: LibraryRow = {
  ...ABBEY,
  id: 2,
  decisionId: 42,
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "tmdb:329865",
  subjectName: "Arrival",
  path: "/library/movies/Arrival (2016)",
  placedHow: "copy",
  quality: null,
};

const DECISION: Decision = {
  id: 41,
  at: "2026-12-03T09:59:00.000Z",
  mediaType: "music",
  subjectKind: "release-group",
  subjectId: "rg-abbey",
  subjectName: "Abbey Road",
  action: "import",
  outcome: "approved",
  gate: null,
  reasons: [],
  quality: ABBEY.quality,
  release: null,
  components: { quality: 0.9 },
  score: 0.8125,
  reason: null,
  runId: "run-7",
};

const STATS: LibraryStats = {
  total: 3,
  byMediaType: { music: 2, movie: 1, tv: 0 },
  byQuality: [{ label: "flac-24", count: 2 }],
};

/** The shell's own reads, answered the same way on every page. */
function shell(call: FetchCall): Response | null {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/features") return json({ features: [], limits: { maxLimit: 200 } });
  if (call.url === "/api/media") return json({ enabled: ["music", "movie", "tv"] });
  return null;
}

function listCalls(): URLSearchParams[] {
  return (stub?.calls ?? [])
    .filter((call) => call.url.startsWith("/api/library?"))
    .map((call) => new URL(call.url, "http://ui.test").searchParams);
}

function lastListCall(): URLSearchParams {
  const calls = listCalls();
  const last = calls[calls.length - 1];
  assert.ok(last, "the page asked for the list");
  return last;
}

async function openFiles(): Promise<void> {
  await screen.findByRole("heading", { name: /^Files \(/ });
}

test("Library lists each placed file and opens it with the decision that let it in", async () => {
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.url === "/api/library/stats") return json({ stats: STATS });
    if (call.url.startsWith("/api/library?")) {
      return json({ entries: [ABBEY, ARRIVAL], page: { limit: 50, offset: 0, returned: 2 } });
    }
    if (call.url === "/api/library/1") return json({ entry: ABBEY });
    if (call.url === "/api/decisions/41") return json({ decision: DECISION });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<LibraryFiles />);
  await openFiles();

  const files = await screen.findByRole("region", { name: "Library files" });
  const abbey = within(files).getByText("Abbey Road").closest("tr");
  assert.ok(abbey);
  assert.match(abbey.textContent ?? "", /release-group:rg-abbey/);
  assert.match(abbey.textContent ?? "", /flac-24 \(rank 9\)/);
  assert.match(abbey.textContent ?? "", /link/);
  const arrival = screen.getByText("Arrival").closest("tr");
  assert.ok(arrival);
  assert.match(arrival.textContent ?? "", /movie.*—.*copy/);

  assert.ok(await screen.findByText("flac-24 · 2"));
  assert.ok(screen.getByRole("heading", { name: "Files (3)" }));
  assert.ok(screen.getByText("2 on this page"));
  assert.ok(screen.getByText("rows 1–2"));
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Previous" }).disabled, true);
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Next" }).disabled, true);

  fireEvent.click(within(abbey).getByRole("button", { name: "Details" }));

  assert.ok(await screen.findByText("File 1"));
  assert.ok(await screen.findByText("flac-24 (rank 9, music-quality v2)"));
  assert.ok(screen.getByText("0.8125"));
  assert.ok(screen.getByText("run run-7"));
  assert.equal(screen.getAllByText(ABBEY.path).length, 2, "the row and the detail both show the path");
  assert.deepEqual(
    stub.calls.map((call) => call.url).filter((url) => /^\/api\/(library\/\d|decisions\/)/.test(url)),
    ["/api/library/1", "/api/decisions/41"],
  );

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  assert.equal(screen.queryByText("File 1"), null);
  assertNoForbiddenText();
});

test("the file ledger is loaded only after opening Files in Library tools", async () => {
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.url === "/api/library/stats") return json({ stats: STATS });
    if (call.url.startsWith("/api/library?")) {
      return json({ entries: [ABBEY, ARRIVAL], page: { limit: 50, offset: 0, returned: 2 } });
    }
    if (call.url.startsWith("/api/library/scans")) {
      return json({ scans: [], page: { limit: 20, offset: 0, returned: 0, total: 0 } });
    }
    if (call.url === "/api/settings") return json({ settings: [] });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  window.history.replaceState(null, "", "/library?panel=scan");
  render(<LibraryPage />);

  // The scan card owns the first view; the ledger is not stacked under it.
  assert.ok(await screen.findByText("Add existing files"));
  assert.equal(screen.queryByText("Abbey Road"), null, "the ledger waits on its tab");
  assert.equal(screen.queryByText("Summary"), null, "there is no separate summary card");
  assert.equal(screen.queryByText("Filters"), null, "the filters live in the ledger card");

  assert.equal(listCalls().length, 0);
  fireEvent.click(screen.getByRole("button", { name: "Library tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Files", exact: true }));
  await screen.findByText("Abbey Road");

  // One card: the counts ride in the header and the filters in the body.
  assert.ok(await screen.findByRole("heading", { name: "Files (3)" }));
  assert.ok(screen.getByText("2 music · 1 movie · 0 TV"));
  assert.ok(screen.getByLabelText(/^Media type/));
  assert.ok(screen.getByText("Abbey Road"));

  fireEvent.click(screen.getByRole("button", { name: "Scan folders" }));
  assert.ok(screen.getByText("Add existing files"));
  assert.equal(screen.queryByText("Abbey Road"), null);
});

test("Escape closes the file drawer and the list stays put", async () => {
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.url === "/api/library/stats") return json({ stats: STATS });
    if (call.url.startsWith("/api/library?")) {
      return json({ entries: [ABBEY, ARRIVAL], page: { limit: 50, offset: 0, returned: 2 } });
    }
    if (call.url === "/api/library/1") return json({ entry: ABBEY });
    if (call.url === "/api/decisions/41") return json({ decision: DECISION });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<LibraryFiles />);
  await openFiles();

  const abbey = (await screen.findByText("Abbey Road")).closest("tr");
  assert.ok(abbey);
  fireEvent.click(within(abbey).getByRole("button", { name: "Details" }));
  const drawer = await screen.findByRole("dialog", { name: "File 1" });
  assert.ok(within(drawer).getByText("The decision behind it"));

  fireEvent.keyDown(drawer, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: "File 1" }), null));
  assert.ok(screen.getByText("Abbey Road"), "the ledger was never left");
});

test("Library filters reach the query, restart at the first page, and page by the server's size", async () => {
  const albums = Array.from({ length: 25 }, (_, index): LibraryRow => ({
    ...ABBEY,
    id: 100 + index,
    subjectId: `rg-${index}`,
    subjectName: `Album ${index}`,
    path: `/library/music/Album ${index}`,
  }));
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.url === "/api/library/stats") return json({ stats: STATS });
    if (call.url.startsWith("/api/library?")) {
      const params = new URL(call.url, "http://ui.test").searchParams;
      const offset = Number(params.get("offset"));
      // The record clamps the requested 50 to 25 and answers with what it used.
      if (params.has("q")) return json({ entries: [], page: { limit: 25, offset, returned: 0 } });
      return json({ entries: albums, page: { limit: 25, offset, returned: 25 } });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<LibraryFiles />);
  await openFiles();

  await screen.findByText("Album 0");
  assert.equal(lastListCall().get("limit"), "50");
  assert.ok(screen.getByText("rows 1–25"));

  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("rows 26–50");
  assert.equal(lastListCall().get("offset"), "25", "the next page starts where the answer ended, not the request");

  fireEvent.change(screen.getByLabelText(/^Media type/), { target: { value: "music" } });
  await waitFor(() => assert.equal(lastListCall().get("mediaType"), "music"));
  assert.equal(lastListCall().get("offset"), "0");
  await screen.findByText("rows 1–25");

  fireEvent.change(screen.getByLabelText(/^Quality/), { target: { value: " flac-24 " } });
  await waitFor(() => assert.equal(lastListCall().get("quality"), "flac-24"));

  fireEvent.change(screen.getByLabelText(/^Text/), { target: { value: "abbey" } });
  await waitFor(() => assert.equal(lastListCall().get("q"), "abbey"));
  assert.equal(lastListCall().get("mediaType"), "music");
  assert.equal(lastListCall().get("quality"), "flac-24");

  assert.ok(await screen.findByText("Nothing matches those filters"));
  assert.ok(screen.getByText("0 on this page · filtered"));
  assert.ok(screen.getByText("0 rows"));
  assertNoForbiddenText();
});

test("an empty library and an unreadable one read differently", async () => {
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.url === "/api/library/stats") {
      return json({ stats: { total: 0, byMediaType: { music: 0, movie: 0, tv: 0 }, byQuality: [] } });
    }
    if (call.url.startsWith("/api/library?")) {
      return json({ entries: [], page: { limit: 50, offset: 0, returned: 0 } });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<LibraryFiles />);
  await openFiles();

  assert.ok(await screen.findByText("No files yet"));
  assert.equal(screen.queryByText("The library could not be read"), null);
  assertNoForbiddenText();

  cleanup();
  stub.restore();
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    return json({ error: { message: "database is locked" } }, 500);
  });

  render(<LibraryFiles />);
  await openFiles();

  assert.ok(await screen.findByText("The library could not be read"));
  assert.ok(screen.getByText("No stats could be read"));
  assert.ok(screen.getAllByText("database is locked").length >= 1);
  assert.equal(screen.queryByText("No files yet"), null);
  assert.equal(screen.queryByText("Nothing has been recorded in the library yet"), null);
  assertNoForbiddenText();
});

test("the decision card waits for the file, and blames drift only on a missing decision", async () => {
  const held = deferred<Response>();
  stub = installFetch((call) => {
    const shared = shell(call);
    if (shared !== null) return shared;
    if (call.url === "/api/library/stats") return json({ stats: STATS });
    if (call.url.startsWith("/api/library?")) {
      return json({ entries: [ABBEY, ARRIVAL], page: { limit: 50, offset: 0, returned: 2 } });
    }
    if (call.url === "/api/library/1") return held.promise;
    if (call.url === "/api/decisions/41") return json({ error: { message: "decision not found" } }, 404);
    if (call.url === "/api/library/2") return json({ error: { message: "database is locked" } }, 500);
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<LibraryFiles />);
  await openFiles();

  const abbey = (await screen.findByText("Abbey Road")).closest("tr");
  const arrival = screen.getByText("Arrival").closest("tr");
  assert.ok(abbey);
  assert.ok(arrival);

  fireEvent.click(within(abbey).getByRole("button", { name: "Details" }));
  assert.ok(await screen.findByText("loading row"));
  assert.ok(screen.getByText("loading decision"));
  assert.doesNotMatch(document.body.textContent ?? "", /No decision could be read|drifted apart/);

  held.resolve(json({ entry: ABBEY }));
  assert.ok(await screen.findByText("decision not found"));
  assert.ok(screen.getByText("No decision could be read"));
  assert.match(document.body.textContent ?? "", /decision 41[^.]*\. A not-found answer means the library and the record have drifted apart/);

  fireEvent.click(within(arrival).getByRole("button", { name: "Details" }));
  assert.ok(await screen.findByText("database is locked"));
  assert.ok(screen.getByText("This file could not be read"));
  assert.ok(screen.getByText("No decision to look up"));
  assert.doesNotMatch(document.body.textContent ?? "", /No such library row|drifted apart/);
  assertNoForbiddenText();
});
