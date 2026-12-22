import "./dom";

import React, { useState } from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SettingsPage from "../app/settings/page";
import { CategoryListEditor } from "../components/controls/category-list";
import type { CategoryOptionView, SettingsDescription } from "../lib/types";
import {
  assertNoForbiddenText,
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

const CATEGORY_SETTING = setting({
  key: "media.music.indexers.categories",
  value: [],
  default: [],
  kind: "list",
  itemKind: "category",
  group: "media",
  scope: "music",
  help:
    "Categories searched for this media type. Leave empty to use each indexer's default; " +
    "selecting a category includes its subcategories, and categories an indexer does not " +
    "declare are skipped.",
});

const CATALOGUE: CategoryOptionView[] = [
  { id: 300, name: "audio", label: "Music", parent: null, mediaType: "music" },
  { id: 310, name: "audio-mp3", label: "Music · MP3", parent: 300, mediaType: "music" },
  { id: 311, name: "audio-lossless", label: "Music · Lossless", parent: 300, mediaType: "music" },
  { id: 200, name: "tv", label: "TV", parent: null, mediaType: "tv" },
  { id: 214, name: "tv-anime", label: "TV · Anime", parent: 200, mediaType: "tv" },
  { id: 400, name: "book", label: "Books", parent: null, mediaType: null },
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

function shell(call: FetchCall): Response | null {
  if (call.url === "/api/overview") return json(overviewFixture());
  if (call.url === "/api/setup") return json(setupFixture());
  if (call.url === "/api/features") {
    return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
  }
  if (call.url === "/api/settings/history?limit=15") return json({ changes: [] });
  if (call.url === "/api/jobs") return json({ running: false, stoppedAt: null, jobs: [] });
  if (call.url === "/api/sites") {
    return json({
      sites: [],
      count: 0,
      categories: CATALOGUE,
      probe: { method: "POST", path: "/api/providers/:id/test", note: "no probe" },
      search: { method: "GET", path: "/api/search" },
    });
  }
  return null;
}

async function openMusicCategorySetting(): Promise<HTMLElement> {
  render(<SettingsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Music" }));
  return screen.findByRole("group", { name: "Categories searched" });
}

test("a media category setting is a default-or-selected picker and saves canonical ids", async () => {
  let saved: number[] = [];
  let sent: unknown = null;
  stub = installFetch((call: FetchCall): Response => {
    const response = shell(call);
    if (response !== null) return response;
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([{
        ...CATEGORY_SETTING,
        value: saved,
        isOverride: saved.length > 0,
      }]));
    }
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      const updates = sent as { value: number[] }[];
      saved = updates[0]?.value ?? [];
      return json({ changed: ["media.music.indexers.categories"] });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  await openMusicCategorySetting();
  const defaultMode = screen.getByRole<HTMLInputElement>("radio", {
    name: "Use each indexer's default",
  });
  const selectedMode = screen.getByRole<HTMLInputElement>("radio", {
    name: "Only selected categories",
  });
  assert.equal(defaultMode.checked, true);
  await waitFor(() => assert.equal(selectedMode.disabled, false));
  assert.equal(screen.queryByRole("checkbox", { name: "Music · Lossless" }), null);

  fireEvent.click(selectedMode);
  const root = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Music" });
  assert.equal(root.checked, true, "the matching media family is the starting selection");
  const lossless = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Music · Lossless",
  });
  assert.equal(lossless.checked, false);
  fireEvent.click(lossless);
  await waitFor(() => assert.equal(lossless.checked, true));

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "media.music.indexers.categories", value: [300, 311] }]),
  );
  assertNoForbiddenText();
});

test("unknown stored ids stay removable, other families are opt-in, and the last category cannot be unchecked", async () => {
  let saved: number[] = [300, 999];
  let sent: unknown = null;
  stub = installFetch((call: FetchCall): Response => {
    const response = shell(call);
    if (response !== null) return response;
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([{ ...CATEGORY_SETTING, value: saved, isOverride: true }]));
    }
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      const updates = sent as { value: number[] }[];
      saved = updates[0]?.value ?? [];
      return json({ changed: ["media.music.indexers.categories"] });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  await openMusicCategorySetting();
  const unknown = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Unknown category 999",
  });
  assert.equal(unknown.checked, true);
  fireEvent.click(unknown);
  await waitFor(() =>
    assert.equal(screen.queryByRole("checkbox", { name: "Unknown category 999" }), null),
  );

  const music = screen.getByRole<HTMLInputElement>("checkbox", { name: "Music" });
  fireEvent.click(music);
  await screen.findByText(/Keep at least one category selected/);
  assert.equal(music.checked, true, "the last selected category stays selected");

  fireEvent.click(screen.getByText(/Other media categories/));
  const anime = await screen.findByRole<HTMLInputElement>("checkbox", { name: "TV · Anime" });
  fireEvent.click(anime);
  await waitFor(() => assert.equal(anime.checked, true));
  assert.match(screen.getByText(/Other media categories/).textContent ?? "", /1 selected/);

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);
  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "media.music.indexers.categories", value: [300, 214] }]),
  );
  assertNoForbiddenText();
});

test("choosing each indexer's default clears the restriction", async () => {
  let saved: number[] = [300];
  let sent: unknown = null;
  stub = installFetch((call: FetchCall): Response => {
    const response = shell(call);
    if (response !== null) return response;
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([{ ...CATEGORY_SETTING, value: saved, isOverride: true }]));
    }
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      const updates = sent as { value: number[] }[];
      saved = updates[0]?.value ?? [];
      return json({ changed: ["media.music.indexers.categories"] });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  await openMusicCategorySetting();
  const defaultMode = screen.getByRole<HTMLInputElement>("radio", {
    name: "Use each indexer's default",
  });
  const selectedMode = screen.getByRole<HTMLInputElement>("radio", {
    name: "Only selected categories",
  });
  assert.equal(selectedMode.checked, true);
  assert.ok(await screen.findByRole("checkbox", { name: "Music" }));

  fireEvent.click(defaultMode);
  await waitFor(() =>
    assert.equal(screen.queryByRole("checkbox", { name: "Music" }), null),
  );
  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);
  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "media.music.indexers.categories", value: [] }]),
  );
});

test("the picker renders whatever catalogue the server publishes, not a local id table", async () => {
  const picks: number[][] = [];
  stub = installFetch((call: FetchCall): Response => {
    assert.equal(call.method, "GET");
    assert.equal(call.url, "/api/sites");
    return json({
      sites: [],
      count: 0,
      categories: [
        { id: 701, name: "custom", label: "Custom Family", parent: null, mediaType: "movie" },
        {
          id: 702,
          name: "custom-child",
          label: "Custom Child",
          parent: 701,
          mediaType: "movie",
        },
      ],
      probe: { method: "POST", path: "/api/providers/:id/test", note: "no probe" },
      search: { method: "GET", path: "/api/search" },
    });
  });

  function Harness() {
    const [ids, setIds] = useState<number[]>([]);
    return (
      <CategoryListEditor
        label="Categories searched"
        ids={ids}
        scope="movie"
        onChange={(next) => {
          picks.push(next);
          setIds(next);
        }}
      />
    );
  }

  render(<Harness />);
  const selected = screen.getByRole<HTMLInputElement>("radio", {
    name: "Only selected categories",
  });
  await waitFor(() => assert.equal(selected.disabled, false));
  fireEvent.click(selected);
  const family = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Custom Family",
  });
  assert.equal(family.checked, true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Custom Child" }));
  await waitFor(() => assert.deepEqual(picks, [[701], [701, 702]]));
});
