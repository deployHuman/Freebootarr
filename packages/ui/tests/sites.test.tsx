/**
 * The Definitions card on the Sites page.
 *
 * The card is on-demand by design: this dashboard has already lost a spec to a
 * page holding two async loads, so the first test pins that nothing reaches
 * `/api/definitions` until the operator asks. The others drive the three
 * answers that matter: a stored row with its declared modes and categories, a
 * broken file reported with its first error, and a probe that the site refused
 * rendered as `kind — reason` rather than as a page error.
 */

import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProvidersPanel } from "../components/settings/ProvidersPanel";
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
});

function renderIndexers(initialQuery = ""): void {
  render(
    <ProvidersPanel
      activeTab="indexers"
      onTabChange={() => {}}
      rows={[]}
      renderSetting={() => null}
      initialQuery={initialQuery}
    />,
  );
}

const DEFINITIONS = {
  definitions: [
    {
      id: "stub-site",
      name: "Stub Site",
      protocol: "torrent",
      privacy: "public",
      modes: ["search", "movie"],
      categories: [2000],
      file: "/state/definitions/stub-site.json",
    },
  ],
  count: 1,
  broken: [
    {
      file: "/state/definitions/old-site.json",
      errors: [
        {
          field: "rows.fields.title",
          code: "missing-title",
          message: "rows.fields.title is required",
        },
      ],
    },
  ],
};

/**
 * Every path the page and the shell read on mount. A definitions call is
 * deliberately not answered here: it is the one request under test, and an
 * unexpected one is a bug rather than something to shrug at.
 */
function route(respond: (call: FetchCall) => Response | null) {
  return (call: FetchCall): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
    if (call.url === "/api/providers/implementations") return json({ implementations: [] });
    const response = respond(call);
    if (response !== null) return response;
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

test("a declared site capability report is shown from Load capabilities, and the live probe is marked unsaved", async () => {
  const provider = {
    id: "knaben-main",
    kind: "site",
    implementation: "knaben",
    name: "Knaben",
    enabled: true,
    archived: false,
    settings: {},
    available: true,
    unavailableReason: null,
    secrets: {},
    hasSecrets: false,
    createdAt: "2026-12-15T08:00:00.000Z",
    updatedAt: "2026-12-15T08:00:00.000Z",
    archivedAt: null,
  };
  const capabilities = {
    modes: { search: true, tv: true, movie: true, music: true },
    parameters: ["q"],
    limits: { default: 50, max: 100 },
    categories: [100, 200],
    pagination: "offset",
  };
  const fetchStub = installFetch((call): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/providers/implementations") {
      return json({
        implementations: [
          {
            id: "knaben",
            kind: "site",
            label: "Knaben (public meta-search)",
            available: true,
            unavailableReason: null,
            settings: [],
            secrets: [],
            defaults: {},
            protocol: "torrent",
            privacy: "public",
            catalogueId: null,
            suggestedDomains: ["knaben.org"],
            requiresDefinition: false,
          },
        ],
      });
    }
    if (call.url === "/api/providers?kind=site") {
      return json({ providers: [provider], count: 1 });
    }
    if (call.url === "/api/sites?capabilities=true") {
      return json({
        sites: [
          {
            ...provider,
            capabilitiesStatus: {
              status: "declared",
              capabilities,
              fetchedAt: null,
              lastError: null,
            },
          },
        ],
        count: 1,
        probe: { method: "POST", path: "/api/providers/:id/test", note: "does not probe" },
        search: { method: "GET", path: "/api/search" },
      });
    }
    if (call.method === "POST" && call.url === "/api/providers/knaben-main/test") {
      return json({
        result: {
          ok: true,
          providerId: "knaben-main",
          kind: "indexer",
          protocol: "torrent",
          privacy: "public",
          capabilities: {
            modes: capabilities.modes,
            parameters: capabilities.parameters,
            limits: capabilities.limits,
            categories: capabilities.categories,
          },
          elapsedMs: 143,
        },
      });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });
  stub = fetchStub;

  renderIndexers();
  await screen.findAllByText("knaben-main");
  assert.equal(screen.queryByText(/Nothing cached yet/), null);
  assert.ok(screen.getByText(/Capabilities not loaded/));

  fireEvent.click(screen.getByRole("button", { name: "Load capabilities" }));
  await screen.findByText("declared capabilities");
  assert.ok(screen.getByText("paging offset"));
  assert.ok(screen.getByText(/2 categories/));
  assert.equal(screen.queryByText(/Capabilities not loaded/), null);
  assert.ok(screen.getByText("Not probed yet."));

  fireEvent.click(screen.getByRole("button", { name: "Probe" }));
  await screen.findByText("Live probe (not saved)");
  assert.ok(screen.getByText(/143 ms/));
  assert.equal(screen.queryByText("Not probed yet."), null);
  assertNoForbiddenText();
});

test("definitions are not read until the operator asks", async () => {
  const fetchStub = installFetch(route(() => null));
  stub = fetchStub;

  renderIndexers();
  await screen.findByRole("button", { name: "Load definitions" });

  // Both provider loads have answered; the mount is complete.
  await waitFor(() => {
    assert.equal(
      fetchStub.calls.filter((call) => call.url === "/api/providers?kind=site").length,
      2,
    );
  });
  assert.equal(
    fetchStub.calls.filter((call) => call.url.startsWith("/api/definitions")).length,
    0,
    "the card must not fetch on mount",
  );
});

test("a linked query fills the search box and waits for the operator", async () => {
  const fetchStub = installFetch(route(() => null));
  stub = fetchStub;

  renderIndexers("Artist & Co / An Album");
  const box = await screen.findByPlaceholderText<HTMLInputElement>(/an artist, an album, a title/);
  await waitFor(() => assert.equal(box.value, "Artist & Co / An Album"));
  assert.ok(document.getElementById("search")?.contains(box), "the link's #search lands on this box");

  await waitFor(() => {
    assert.equal(
      fetchStub.calls.filter((call) => call.url === "/api/providers?kind=site").length,
      2,
    );
  });
  assert.equal(
    fetchStub.calls.filter((call) => call.url.startsWith("/api/search")).length,
    0,
    "a linked query must not reach a tracker on its own",
  );
});

test("loading lists rows, modes and every broken file with its first error", async () => {
  stub = installFetch(
    route((call) => (call.url === "/api/definitions" ? json(DEFINITIONS) : null)),
  );

  renderIndexers();
  fireEvent.click(await screen.findByRole("button", { name: "Load definitions" }));

  await waitFor(() => {
    assert.ok(screen.getByText("Stub Site"));
  });
  const body = document.body.textContent ?? "";
  assert.match(body, /stub-site/);
  assert.match(body, /search/);
  assert.match(body, /movie/);
  assert.match(body, /2000/);
  assert.ok(screen.getByText("/state/definitions/old-site.json"));
  assert.match(body, /missing-title/);
  assert.match(body, /rows\.fields\.title/);
  assertNoForbiddenText();
});

test("a refused probe is shown as its kind and reason, not as a page error", async () => {
  stub = installFetch(
    route((call) => {
      if (call.url === "/api/definitions") return json(DEFINITIONS);
      if (call.method === "POST" && call.url === "/api/definitions/stub-site/test") {
        return json({ id: "stub-site", ok: false, kind: "http", reason: "HTTP 403 from the site" });
      }
      return null;
    }),
  );

  renderIndexers();
  fireEvent.click(await screen.findByRole("button", { name: "Load definitions" }));
  fireEvent.click(await screen.findByRole("button", { name: "Probe" }));

  await waitFor(() => {
    assert.ok(screen.getByText("HTTP 403 from the site"));
  });
  assert.ok(screen.getByText("http"));
  assertNoForbiddenText();
});

test("remove asks first, sends DELETE, and reads the listing again", async () => {
  let listed = 0;
  const fetchStub = installFetch(
    route((call) => {
      if (call.method === "GET" && call.url === "/api/definitions") {
        listed += 1;
        return json(
          listed === 1 ? DEFINITIONS : { definitions: [], count: 0, broken: [] },
        );
      }
      if (call.method === "DELETE" && call.url === "/api/definitions/stub-site") {
        return json({ removed: "stub-site" });
      }
      return null;
    }),
  );
  stub = fetchStub;

  const originalConfirm = window.confirm.bind(window);
  window.confirm = () => true;
  try {
    renderIndexers();
    fireEvent.click(await screen.findByRole("button", { name: "Load definitions" }));
    // One Remove per valid row and one per broken file; the first is the row.
    const [rowRemove] = await screen.findAllByRole("button", { name: "Remove" });
    assert.ok(rowRemove !== undefined, "the definition row has a Remove control");
    fireEvent.click(rowRemove);

    await waitFor(() => {
      assert.ok(screen.getByText(/No definitions stored/));
    });
    assert.equal(listed, 2, "the card re-reads the listing after a removal");
    assert.equal(fetchStub.calls.filter((call) => call.method === "DELETE").length, 1);
  } finally {
    window.confirm = originalConfirm;
  }
});

test("a broken file can be withdrawn by the id its file name carries", async () => {
  const fetchStub = installFetch(
    route((call) => {
      if (call.method === "GET" && call.url === "/api/definitions") return json(DEFINITIONS);
      if (call.method === "DELETE" && call.url === "/api/definitions/old-site") {
        return json({ removed: "old-site" });
      }
      return null;
    }),
  );
  stub = fetchStub;

  const originalConfirm = window.confirm.bind(window);
  window.confirm = () => true;
  try {
    renderIndexers();
    fireEvent.click(await screen.findByRole("button", { name: "Load definitions" }));
    // The broken row is rendered after the definition rows.
    const removes = await screen.findAllByRole("button", { name: "Remove" });
    const brokenRemove = removes[1];
    assert.ok(brokenRemove !== undefined, "the broken file gets a Remove control too");
    fireEvent.click(brokenRemove);

    await waitFor(() => {
      assert.equal(fetchStub.calls.filter((call) => call.method === "DELETE").length, 1);
    });
    assert.equal(
      fetchStub.calls.find((call) => call.method === "DELETE")?.url,
      "/api/definitions/old-site",
    );
  } finally {
    window.confirm = originalConfirm;
  }
});

test("a cancelled removal sends nothing", async () => {
  const fetchStub = installFetch(
    route((call) => (call.url === "/api/definitions" ? json(DEFINITIONS) : null)),
  );
  stub = fetchStub;

  const originalConfirm = window.confirm.bind(window);
  window.confirm = () => false;
  try {
    renderIndexers();
    fireEvent.click(await screen.findByRole("button", { name: "Load definitions" }));
    const [declinedRemove] = await screen.findAllByRole("button", { name: "Remove" });
    assert.ok(declinedRemove !== undefined, "the definition row has a Remove control");
    fireEvent.click(declinedRemove);

    assert.equal(fetchStub.calls.filter((call) => call.method === "DELETE").length, 0);
    assert.ok(screen.getByText("Stub Site"));
  } finally {
    window.confirm = originalConfirm;
  }
});

/**
 * The Grab control on a search result.
 *
 * The row must post an indexer + guid, never the download URL: a tracker link
 * carries the user's passkey. The operator confirms one grab; the server
 * records the approval, so no decision id is typed. This test asserts the
 * absence of a URL in the request body, which is the security property, not
 * just the happy path.
 */
test("a search row grabs with a server-recorded approval and reports the outcome", async () => {
  let outcome: {
    state: string;
    clientItemId: string | null;
    endReason: string | null;
    endReasonLabel?: string | null;
    endReasonHint?: string | null;
  } = {
    state: "sent", clientItemId: "client-job-1", endReason: null,
  };
  const searches = [
    {
      id: "candidate-1",
      key: { tier: "info-hash", value: "c".repeat(40) },
      indexerCount: 1,
      release: {
        id: "rel-1",
        title: "Candidate.Release.2026",
        sizeBytes: 4096,
        publishedAt: "2026-12-01T00:00:00.000Z",
        categories: [3000],
        indexerCategories: ["Audio"],
        guid: "guid-candidate",
        protocol: "torrent",
        seeders: 12,
        peers: 13,
        infoHash: "c".repeat(40),
      },
      origin: { indexerId: "torznab-a" },
      sources: [
        {
          indexerId: "torznab-a",
          indexerName: "Tracker A",
          guid: "guid-candidate",
          seeders: 12,
          sizeBytes: 4096,
          publishedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
  ];

  // Its own handler, not `route()`: that helper answers the provider list with
  // zero rows, and the page disables the search button until one exists.
  const fetchStub = installFetch((call): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/providers/implementations") return json({ implementations: [] });
    if (call.url === "/api/providers?kind=site") {
      return json({
        providers: [
          {
            id: "torznab-a",
            kind: "site",
            implementation: "torznab",
            name: "Tracker A",
            enabled: true,
            archived: false,
            settings: { baseUrl: "https://tracker.example.test" },
            available: true,
            unavailableReason: null,
            secrets: {},
            hasSecrets: false,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            archivedAt: null,
          },
        ],
        count: 1,
      });
    }
    if (call.url.startsWith("/api/search?")) {
      return json({
        candidates: searches,
        outcomes: [
          { indexerId: "torznab-a", indexerName: "Tracker A", tier: 1, status: "ok", count: 1, reason: null },
        ],
        routing: {
          mediaType: null,
          setting: null,
          configured: false,
          tiers: [
            {
              tier: 1,
              status: "answered",
              indexerIds: ["torznab-a"],
              candidateCount: 1,
              answeredByTier: null,
            },
          ],
          unmatched: [],
          skipped: [],
        },
        deadlineExceeded: false,
        counts: { indexers: 1, answered: 1, refused: 0, failed: 0, timedOut: 0, candidates: 1 },
      });
    }
    if (call.url === "/api/acquisition/grab" && call.method === "POST") {
      return json({ grab: { id: "grab-1", releaseId: "rel-1", ...outcome } }, 201);
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });
  stub = fetchStub;

  renderIndexers();
  fireEvent.change(await screen.findByPlaceholderText(/an artist, an album, a title/), {
    target: { value: "Candidate" },
  });
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "movie" } });
  fireEvent.click(screen.getByRole("button", { name: "Run search" }));

  async function submit(): Promise<void> {
    fireEvent.click(await screen.findByRole("button", { name: "Grab", exact: true }));
    assert.equal(screen.queryByLabelText("Approved decision ID"), null);
    fireEvent.click(screen.getByRole("button", { name: "Confirm grab" }));
  }

  await submit();
  await screen.findByText("Sent", { exact: true });
  assert.equal(screen.getByRole("link", { name: "View in Downloads" }).getAttribute("href"), "/downloads?q=grab-1");

  const post = fetchStub.calls.find(
    (call) => call.method === "POST" && call.url === "/api/acquisition/grab",
  );
  assert.ok(post, "the grab posted to the acquisition route");
  assert.deepEqual(post.body, {
    approve: true,
    mediaType: "movie",
    candidate: {
      indexerId: "torznab-a",
      guid: "guid-candidate",
      title: "Candidate.Release.2026",
    },
  });
  assert.doesNotMatch(JSON.stringify(post.body), /downloadUrl|passkey|https?:/);

  outcome = {
    state: "failed",
    clientItemId: null,
    endReason: "send-refused:auth",
    endReasonLabel: "The download client refused the sign-in.",
    endReasonHint: "Check its username and password in Settings → Downloads & import → Clients.",
  };
  await submit();
  await screen.findByText("Failed", { exact: true });
  assert.ok(
    screen.getByText(
      "The download client refused the sign-in. Check its username and password in Settings → Downloads & import → Clients.",
    ),
  );

  outcome = { state: "failed", clientItemId: null, endReason: "send-refused:auth" };
  await submit();
  await screen.findByText("Failed", { exact: true });
  assert.ok(screen.getByText("Client refusal: auth."), "without a server label the raw code stays legible");

  outcome = { state: "queued", clientItemId: null, endReason: null };
  await submit();
  await screen.findByText("Queued", { exact: true });

  outcome = { state: "sent", clientItemId: null, endReason: null };
  await submit();
  await screen.findByText("Not confirmed", { exact: true });
  assert.ok(screen.getByText(/Check Downloads before retrying/));
  assert.equal(screen.queryByText("Sent", { exact: true }), null);
});
