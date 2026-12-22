import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import SettingsPage from "../app/settings/page";
import { ProvidersPanel } from "../components/settings/ProvidersPanel";
import type { SettingsDescription } from "../lib/types";
import {
  installFetch,
  json,
  overviewFixture,
  setupFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function setting(
  overrides: Partial<SettingsDescription> & { key: string },
): SettingsDescription {
  return {
    value: null,
    default: null,
    isOverride: false,
    note: null,
    help: null,
    updatedAt: null,
    updatedBy: null,
    kind: "text",
    values: null,
    min: null,
    max: null,
    itemKind: null,
    opaque: false,
    group: "general",
    scope: "shared",
    unit: null,
    allowEmpty: false,
    minItems: null,
    ...overrides,
  };
}

const SEARCH_ORDER = setting({
  key: "media.movie.indexers.tiers",
  value: [],
  default: [],
  kind: "tiers",
  itemKind: null,
  group: "media",
  scope: "movie",
  help: "Ordered tiers of sites searched for this media type.",
});

const SITE_ROWS = [
  { id: "site-a", name: "Site A", enabled: true },
  { id: "site-b", name: "Site B", enabled: true },
  { id: "site-c", name: "Site C", enabled: false },
];

function settingsResponse(rows: SettingsDescription[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const defaults: Record<string, unknown> = {};
  for (const entry of rows) {
    values[entry.key] = entry.value;
    defaults[entry.key] = entry.default;
  }
  return {
    settings: rows,
    values,
    defaults,
    leafKeys: rows.map((entry) => entry.key),
    actor: "test",
  };
}

test("the media search-order editor seeds ordered tiers, edits them, and saves the nested arrays", async () => {
  let sent: unknown = null;
  let savedTiers: unknown = [];
  stub = installFetch((call: FetchCall): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/setup") return json(setupFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/settings/history?limit=15") return json({ changes: [] });
    if (call.url === "/api/jobs") return json({ running: false, stoppedAt: null, jobs: [] });
    if (call.url === "/api/sites") {
      return json({
        sites: SITE_ROWS,
        count: SITE_ROWS.length,
        probe: { method: "POST", path: "/api/providers/:id/test", note: "no probe" },
        search: { method: "GET", path: "/api/search" },
      });
    }
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(
        settingsResponse([
          {
            ...SEARCH_ORDER,
            value: savedTiers,
            isOverride: Array.isArray(savedTiers) && savedTiers.length > 0,
          },
        ]),
      );
    }
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      const updates = sent as { key: string; value: unknown }[];
      savedTiers = updates[0]?.value ?? [];
      return json({ changed: ["media.movie.indexers.tiers"] });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  render(<SettingsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Movies" }));
  await screen.findByText("Search order");

  const allSites = screen.getByRole<HTMLInputElement>("radio", { name: "All enabled sites" });
  const ordered = screen.getByRole<HTMLInputElement>("radio", { name: "Ordered tiers" });
  assert.equal(allSites.checked, true);
  assert.equal(ordered.checked, false);
  await waitFor(() => assert.equal(ordered.disabled, false));

  fireEvent.click(ordered);
  await screen.findByRole("heading", { name: "Tier 1" });
  assert.equal(ordered.checked, true);
  assert.equal(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Tier for Site A" }).value,
    "0",
  );
  assert.equal(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Tier for Site B" }).value,
    "0",
  );
  assert.equal(screen.queryByRole("combobox", { name: "Tier for Site C" }), null);
  const poolChoice = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Add Site C to a tier",
  });
  assert.match(poolChoice.closest("li")?.textContent ?? "", /disabled/);

  fireEvent.click(screen.getByRole("button", { name: "Add tier" }));
  await screen.findByRole("heading", { name: "Tier 2" });
  await screen.findByText("Tier 2 needs at least one site.");
  assert.equal(screen.getByRole("button", { name: /^Save/ }).hasAttribute("disabled"), true);

  fireEvent.change(screen.getByRole("combobox", { name: "Tier for Site B" }), {
    target: { value: "1" },
  });
  await waitFor(() => {
    assert.equal(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Tier for Site B" }).value,
      "1",
    );
  });
  assert.equal(screen.queryByText("Tier 2 needs at least one site."), null);

  fireEvent.click(screen.getByRole("button", { name: "Move Tier 2 up" }));
  await waitFor(() => {
    assert.equal(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Tier for Site B" }).value,
      "0",
    );
    assert.equal(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Tier for Site A" }).value,
      "1",
    );
  });
  assert.equal(screen.getByRole("button", { name: "Move Tier 1 up" }).hasAttribute("disabled"), true);
  assert.equal(
    screen.getByRole("button", { name: "Move Tier 2 down" }).hasAttribute("disabled"),
    true,
  );

  fireEvent.change(screen.getByRole("combobox", { name: "Tier for Site A" }), {
    target: { value: "" },
  });
  await screen.findByRole("combobox", { name: "Add Site A to a tier" });
  assert.equal(screen.queryByRole("combobox", { name: "Tier for Site A" }), null);
  await screen.findByText("Tier 2 needs at least one site.");
  assert.equal(screen.getByRole("button", { name: /^Save/ }).hasAttribute("disabled"), true);

  fireEvent.change(screen.getByRole("combobox", { name: "Add Site A to a tier" }), {
    target: { value: "1" },
  });
  await waitFor(() => {
    assert.equal(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Tier for Site A" }).value,
      "1",
    );
  });
  assert.equal(screen.queryByRole("combobox", { name: "Add Site A to a tier" }), null);

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);
  await waitFor(() => {
    assert.deepEqual(sent, [
      { key: "media.movie.indexers.tiers", value: [["site-b"], ["site-a"]] },
    ]);
  });
  await screen.findByText("Saved 1 setting.");
});

function candidate(index: number) {
  return {
    id: `site-a:guid-${index}`,
    key: { tier: "guid", value: `site-a:guid-${index}` },
    indexerCount: 1,
    release: {
      id: `site-a:guid-${index}`,
      title: `Candidate ${String(index).padStart(2, "0")} 2026 1080p`,
      sizeBytes: 1_000_000,
      publishedAt: "2026-12-01T00:00:00.000Z",
      categories: [111],
      indexerCategories: [],
      guid: `guid-${index}`,
      protocol: "torrent",
      seeders: 10,
      peers: 1,
      infoHash: null,
    },
    origin: { indexerId: "site-a" },
    sources: [
      {
        indexerId: "site-a",
        indexerName: "Site A",
        guid: `guid-${index}`,
        seeders: 10,
        sizeBytes: 1_000_000,
        publishedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  };
}

test("a typed search reports tier statuses and skipped sites and can show every candidate", async () => {
  const provider = {
    id: "site-a",
    kind: "site",
    implementation: "torznab",
    name: "Site A",
    enabled: true,
    archived: false,
    settings: { baseUrl: "https://a.example.test" },
    available: true,
    unavailableReason: null,
    secrets: {},
    hasSecrets: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    archivedAt: null,
  };
  const fetchStub = installFetch((call: FetchCall): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/setup") return json(setupFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [] });
    }
    if (call.url === "/api/providers?kind=site") {
      return json({ providers: [provider], count: 1 });
    }
    if (call.url.startsWith("/api/search?")) {
      return json({
        candidates: Array.from({ length: 12 }, (_value, index) => candidate(index + 1)),
        outcomes: [
          {
            indexerId: "site-a",
            indexerName: "Site A",
            tier: 1,
            status: "ok",
            releaseCount: 0,
            droppedCount: null,
            durationMs: 20,
            errorKind: null,
            error: null,
          },
          {
            indexerId: "site-c",
            indexerName: "Site C",
            tier: 2,
            status: "ok",
            releaseCount: 12,
            droppedCount: null,
            durationMs: 25,
            errorKind: null,
            error: null,
          },
        ],
        routing: {
          mediaType: "movie",
          setting: "media.movie.indexers.tiers",
          configured: true,
          tiers: [
            {
              tier: 1,
              status: "empty",
              indexerIds: ["site-a"],
              candidateCount: 0,
              answeredByTier: null,
            },
            {
              tier: 2,
              status: "answered",
              indexerIds: ["site-c"],
              candidateCount: 12,
              answeredByTier: 2,
            },
            {
              tier: 3,
              status: "not-reached",
              indexerIds: ["site-d"],
              candidateCount: 0,
              answeredByTier: 2,
            },
          ],
          unmatched: ["site-z"],
          skipped: [
            {
              indexerId: "site-b",
              indexerName: "Site B",
              reason: "not-in-tiers",
              setting: "media.movie.indexers.tiers",
              tier: null,
            },
            {
              indexerId: "site-d",
              indexerName: "Site D",
              reason: "later-tier-not-reached",
              setting: "media.movie.indexers.tiers",
              tier: 3,
            },
          ],
        },
        deadlineExceeded: false,
        counts: {
          indexers: 2,
          answered: 2,
          refused: 0,
          failed: 0,
          timedOut: 0,
          candidates: 12,
        },
      });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });
  stub = fetchStub;

  render(
    <ProvidersPanel
      activeTab="indexers"
      onTabChange={() => {}}
      rows={[]}
      renderSetting={() => null}
    />,
  );
  fireEvent.change(await screen.findByPlaceholderText(/an artist, an album, a title/), {
    target: { value: "Routing Film" },
  });
  fireEvent.change(screen.getByLabelText("Type"), { target: { value: "movie" } });
  fireEvent.click(screen.getByRole("button", { name: "Run search" }));

  await screen.findByText(/2 skipped/);
  const searchCall = fetchStub.calls.find(
    (call) => call.method === "GET" && call.url.startsWith("/api/search?"),
  );
  assert.ok(searchCall !== undefined);
  const params = new URL(searchCall.url, "http://localhost").searchParams;
  assert.equal(params.get("mode"), "movie");
  assert.equal(params.get("q"), "Routing Film");

  assert.ok(
    screen.getByText(
      /media\.movie\.indexers\.tiers: Tier 1 site-a → Tier 2 site-c → Tier 3 site-d/,
    ),
  );
  assert.ok(screen.getByText(/names no enabled site: site-z/));
  assert.ok(screen.getByText("Tier 1: found nothing"));
  assert.ok(screen.getByText("Tier 2: answered"));
  assert.ok(screen.getByText("Tier 3: not reached (tier 2 answered)"));

  const responses = screen.getByRole("region", { name: "Indexer responses" });
  assert.equal(within(responses).getAllByText("skipped").length, 2);
  assert.ok(within(responses).getByText(/not in any tier/));
  assert.ok(within(responses).getByText(/earlier tier answered/));
  assert.equal(within(responses).getAllByText(/media\.movie\.indexers\.tiers/).length, 2);
  const siteARow = within(responses).getByText("Site A").closest("tr");
  assert.ok(siteARow !== null);
  assert.equal(siteARow.children[1]?.textContent, "1");
  const siteBRow = within(responses).getByText("Site B").closest("tr");
  assert.ok(siteBRow !== null);
  assert.equal(siteBRow.children[1]?.textContent, "—");
  const siteDRow = within(responses).getByText("Site D").closest("tr");
  assert.ok(siteDRow !== null);
  assert.equal(siteDRow.children[1]?.textContent, "3");

  assert.equal(screen.queryByText(/Candidate 12/), null);
  fireEvent.click(screen.getByRole("button", { name: "Show all 12 candidates" }));
  await screen.findByText(/Candidate 12/);
});
