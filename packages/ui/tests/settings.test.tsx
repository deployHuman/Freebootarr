import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SettingsPage from "../app/settings/page";
import type { SettingsDescription } from "../lib/types";
import {
  assertNoForbiddenText,
  deferred,
  installFetch,
  json,
  overviewFixture,
  setupFixture,
  type Deferred,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;
let settled: Deferred<Response>[] = [];

/**
 * A response the test resolves by hand. `afterEach` settles any that a failing
 * test left open, because a promise that stays pending makes node:test report
 * "Promise resolution is still pending" and hide the assertion that broke.
 */
function pendingResponse(): Deferred<Response> {
  const entry = deferred<Response>();
  settled.push(entry);
  return entry;
}

afterEach(() => {
  for (const entry of settled) entry.resolve(json({ changed: [] }));
  settled = [];
  cleanup();
  stub?.restore();
  stub = null;
  window.history.replaceState(null, "", "/");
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

const DELETE_FILES = setting({
  key: "downloads.delete_files_after_import",
  value: false,
  default: false,
  kind: "boolean",
  group: "downloads",
});

const IMPORT_MODE = setting({
  key: "import.mode",
  value: "dry-run",
  default: "dry-run",
  kind: "enum",
  values: ["dry-run", "apply"],
  group: "import",
});

const STALL_HOURS = setting({
  key: "downloads.stall_hours",
  value: 24,
  default: 24,
  kind: "number",
  min: 1,
  max: 168,
  unit: "hours",
  group: "downloads",
});

const FAIL_HOURS = setting({
  key: "downloads.fail_hours",
  value: 48,
  default: 48,
  kind: "number",
  min: 1,
  max: 720,
  unit: "hours",
  group: "downloads",
});

const MIN_SCORE = setting({
  key: "min_score",
  value: 3.5,
  default: 5,
  isOverride: true,
  kind: "number",
  min: 0,
  max: 10,
  group: "scoring",
});

const CHART_WEIGHT = setting({
  key: "weights.chart",
  value: 1,
  default: 1,
  kind: "number",
  min: 0,
  max: 20,
  unit: "multiplier",
  group: "scoring",
  scope: "music",
});

const PREFERRED = setting({
  key: "preferred_genres",
  value: { metal: 4, doom: 2 },
  default: {},
  kind: "map",
  itemKind: "number",
  min: 0,
  max: 100,
  opaque: true,
  group: "taste",
  scope: "music",
});

const SEEDS = setting({
  key: "seed_artists",
  value: ["11111111-2222-3333-4444-555555555555"],
  default: [],
  kind: "list",
  itemKind: "mbid",
  group: "taste",
  scope: "music",
});

const CHANNEL_LABELS = setting({
  key: "radio.station_labels",
  value: { "1": "Main" },
  default: {},
  kind: "map",
  itemKind: "string",
  opaque: true,
  group: "radio",
  scope: "music",
});

const RADIO_STATIONS = setting({
  key: "radio.stations",
  value: ["sr:164"],
  default: [],
  kind: "list",
  itemKind: "string",
  group: "radio",
  scope: "music",
});

const RADIO_LABELS = setting({
  key: "radio.station_labels",
  value: { "sr:164": "P3" },
  default: {},
  kind: "map",
  itemKind: "string",
  opaque: true,
  group: "radio",
  scope: "music",
});

const RADIO_COUNTRY = setting({
  key: "radio.country",
  value: "SE",
  default: "",
  kind: "region",
  group: "radio",
  scope: "music",
  allowEmpty: true,
});

const RADIO_LANGUAGE = setting({
  key: "radio.language",
  value: "sv-SE",
  default: "",
  kind: "language",
  group: "radio",
  scope: "music",
  allowEmpty: true,
});

const INSTANCE_NAME = setting({
  key: "general.instance_name",
  value: "Freebootarr",
  default: "Freebootarr",
  kind: "text",
  group: "general",
});

const TIMEZONE = setting({
  key: "general.timezone",
  value: "Europe/Stockholm",
  default: "UTC",
  kind: "timezone",
  group: "general",
});

const LIDARR_URL = setting({
  key: "library.lidarr_url",
  value: "http://lidarr.lan:8686",
  default: "",
  kind: "text",
  group: "migration",
  scope: "music",
  hidden: true,
  allowEmpty: true,
});

const FINGERPRINT_COMMAND = setting({
  key: "library.fingerprint_command",
  value: "fpcalc",
  default: "fpcalc",
  kind: "text",
  group: "library",
  scope: "music",
  hidden: true,
});

const WRITE_METADATA = setting({
  key: "library.write_metadata",
  value: false,
  default: false,
  kind: "boolean",
  group: "metadata",
  scope: "shared",
});

const HISTORY = {
  id: 11,
  at: "2026-12-04T10:00:00.000Z",
  by: "admin",
  key: "min_score",
  before: 5,
  after: 3.5,
  note: null,
};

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

function handlerFor(
  respond: (call: FetchCall) => Response | Promise<Response> | null,
): (call: FetchCall) => Response | Promise<Response> {
  return (call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/settings/history?limit=15") {
      return json({ changes: [HISTORY] });
    }
    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/setup") return json(setupFixture());
    if (call.url === "/api/security/encryption") {
      return json({
        key: {
          source: "file",
          fingerprint: "0123456789abcdef",
          keyFile: "/var/lib/freebootarr/secrets/provider.key",
          createdAt: "2026-12-01T09:00:00.000Z",
          archivedKeys: 0,
        },
        coverage: { sealed: 0, plaintext: 0, unreadable: 0, legacy: 0 },
        trouble: [],
        rotation: { allowed: true, reason: null },
      });
    }
    if (call.url === "/api/providers/implementations") return json({ implementations: [] });
    if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [], count: 0 });
    }
    if (call.url === "/api/integrations/implementations") return json({ implementations: [] });
    if (call.url === "/api/integrations") return json({ instances: [], envFallback: false });
    if (call.url.startsWith("/api/jobs/runs")) return json({ runs: [] });
    if (call.url === "/api/sites") {
      return json({
        sites: [],
        count: 0,
        categories: [],
        probe: { method: "POST", path: "/api/providers/:id/test", note: "no probe" },
        search: { method: "GET", path: "/api/search" },
      });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

function category(name: string | RegExp): HTMLButtonElement {
  return within(screen.getByRole("navigation", { name: "Settings categories" }))
    .getByRole("button", { name });
}

async function openRail(name: string | RegExp): Promise<void> {
  const nav = await screen.findByRole("navigation", { name: "Settings categories" });
  const button = within(nav).getByRole("button", { name });
  if (button.getAttribute("aria-current") !== "true") fireEvent.click(button);
}

async function openDownloadsPolicy(): Promise<void> {
  await openRail(/^Downloads & import/);
  fireEvent.click(await screen.findByRole("button", { name: "Policy" }));
}


test("Overview is the Shared home: checks open their page and recent changes open the setting", async () => {
  const changed = {
    ...INSTANCE_NAME,
    value: "Home",
    isOverride: true,
    updatedAt: "2026-12-04T10:00:00.000Z",
    updatedBy: "admin",
  };
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([changed, DELETE_FILES]));
      }
      if (call.url === "/api/setup") {
        return json({
          ...setupFixture(),
          ready: false,
          next: "provider",
          checks: [
            {
              id: "roots",
              ok: true,
              detail: "The download root and effective library roots are set and absolute.",
            },
            { id: "provider", ok: false, detail: "No enabled download client is configured." },
            { id: "site", ok: true, detail: "One site is enabled." },
            { id: "library", ok: true, detail: "One library row is recorded." },
            { id: "lookups", ok: false, detail: "No TMDB key is set; lookups that need it are off." },
          ],
        });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  const nav = await screen.findByRole("navigation", { name: "Settings categories" });
  for (const label of ["Overview", "Connections", "Downloads & import", "Media", "Server"]) {
    assert.ok(within(nav).getByRole("button", { name: new RegExp(`^${label}`) }), label);
  }
  for (const gone of ["Providers", "General", "Instance identity", "Logs"]) {
    assert.equal(within(nav).queryByRole("button", { name: gone }), null, `${gone} is not a rail page`);
  }
  assert.equal(category("Overview").getAttribute("aria-current"), "true");
  await screen.findByRole("heading", { name: "Finish setup" });
  assert.equal(screen.getByRole("link", { name: "Setup wizard" }).getAttribute("href"), "/setup");
  await screen.findByText(/No enabled download client is configured/);
  assert.ok(screen.getByText("Needs attention"));
  assert.ok(screen.getByText("Optional"));
  assert.equal(
    category("Connections").getAttribute("aria-current"),
    null,
    "a change elsewhere does not move the rail on the Overview",
  );

  fireEvent.click(screen.getByRole("button", { name: "Open download clients" }));
  await screen.findByText("Configured clients");
  const params = new URLSearchParams(window.location.search);
  assert.equal(params.get("scope"), "shared");
  assert.equal(params.get("category"), "downloads");
  assert.equal(params.get("tab"), "clients");

  fireEvent.click(category("Overview"));
  await screen.findByRole("heading", { name: "Recently changed" });
  const recent = await screen.findByText("general.instance_name");
  const row = recent.closest("li");
  assert.ok(row);
  fireEvent.click(within(row).getByRole("button", { name: "Open Instance name" }));
  await screen.findByLabelText("Instance name");
  assert.equal(new URLSearchParams(window.location.search).get("category"), "server");
  assertNoForbiddenText();
});

test("search keeps the rail, names the destination page and points at matches in other scopes", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME, DELETE_FILES, CHART_WEIGHT]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Server");
  const filter = await screen.findByRole<HTMLInputElement>("searchbox", { name: "Find a setting" });
  fireEvent.change(filter, { target: { value: "delete files" } });
  await screen.findByText("Delete files after import");

  const nav = screen.getByRole("navigation", { name: "Settings categories" });
  const matchedPage = within(nav).getByRole("button", { name: /^Downloads & import/ });
  assert.equal(
    matchedPage.getAttribute("aria-current"),
    null,
    "the rail stays visible while filtering and marks the page that holds the match",
  );
  assert.match(matchedPage.textContent ?? "", /1 match/);
  assert.ok(screen.getByRole("heading", { name: "Downloads & import" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Downloads & import" }));
  await screen.findByRole("switch", { name: "Delete files after import" });
  assert.equal(new URLSearchParams(window.location.search).get("category"), "downloads");

  fireEvent.change(screen.getByRole("searchbox", { name: "Find a setting" }), {
    target: { value: "chart weight" },
  });
  await screen.findByText(/Also in/);
  fireEvent.click(screen.getByRole("button", { name: /Music \(1\)/ }));
  await screen.findByRole("textbox", { name: "Chart weight" });
  assert.equal(new URLSearchParams(window.location.search).get("scope"), "music");
  assertNoForbiddenText();
});

test("Discard clears unsaved drafts from the sticky save bar", async () => {
  stub = installFetch(
    handlerFor((call) =>
      call.method === "GET" && call.url === "/api/settings"
        ? json(settingsResponse([INSTANCE_NAME]))
        : null,
    ),
  );

  render(<SettingsPage />);
  await openRail("Server");
  const input = await screen.findByLabelText<HTMLInputElement>("Instance name");
  const bar = screen.getByRole("region", { name: "Unsaved settings" });
  assert.equal(
    within(bar).getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled,
    true,
    "nothing to save yet",
  );

  fireEvent.change(input, { target: { value: "Renamed" } });
  await waitFor(() => assert.ok(within(bar).getByRole("button", { name: "Save (1)" })));
  assert.match(bar.textContent ?? "", /1 unsaved change/);

  fireEvent.click(within(bar).getByRole("button", { name: "Discard" }));
  assert.equal(input.value, "Freebootarr");
  assert.equal(
    within(bar).getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled,
    true,
  );
  assertNoForbiddenText();
});

test("the Music scope keeps its pages local: tabs hold the writing, quality and discovery pages", async () => {
  stub = installFetch(
    handlerFor((call) =>
      call.method === "GET" && call.url === "/api/settings"
        ? json(
            settingsResponse([
              CHART_WEIGHT,
              PREFERRED,
              { ...MUSIC_WRITE_TAGS, scope: "music" },
            ]),
          )
        : null,
    ),
  );

  render(<SettingsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Music" }));
  const nav = screen.getByRole("navigation", { name: "Settings categories" });
  for (const label of ["Library & quality", "Metadata & artwork", "Wanted limits", "Taste & radio"]) {
    assert.ok(within(nav).getByRole("button", { name: new RegExp(`^${label}`) }), label);
  }
  assert.equal(within(nav).queryByRole("button", { name: "Scoring" }), null);
  await screen.findByText("music.write_tags");
  fireEvent.click(within(nav).getByRole("button", { name: "Wanted limits" }));
  await screen.findByRole("textbox", { name: "Chart weight" });
  fireEvent.click(within(nav).getByRole("button", { name: "Taste & radio" }));
  await screen.findByText("preferred_genres");
  assertNoForbiddenText();
});


test("Connections opens on Indexers for a real payload, not the notifications tab", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(
          settingsResponse([
            INSTANCE_NAME,
            setting({
              key: "indexers.retry_count",
              value: 1,
              default: 1,
              kind: "number",
              min: 0,
              max: 5,
              group: "indexers",
            }),
            setting({
              key: "notifications.webhook_url",
              value: "",
              default: "",
              kind: "text",
              group: "notifications",
              writeOnly: true,
              allowEmpty: true,
            }),
          ]),
        );
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Connections");
  const tabs = within(await screen.findByRole("group", { name: "Provider settings" }));
  const indexers = await tabs.findByRole("button", { name: "Indexers" });
  assert.equal(indexers.getAttribute("aria-pressed"), "true");
  assert.equal(tabs.getByRole("button", { name: "Notifications" }).getAttribute("aria-pressed"), "false");
  assert.ok(document.querySelector('[data-setting="indexers.retry_count"]'));
  assertNoForbiddenText();
});

test("a setting hash alone resolves its scope, and the hash outranks a stale category", async () => {
  const movieQuality = setting({
    key: "media.movie.quality.profile",
    value: "bluray-1080p",
    default: "any",
    kind: "enum",
    values: ["any", "bluray-1080p"],
    group: "media",
    scope: "movie",
  });
  const movieNfo = setting({
    key: "media.movie.metadata.nfo",
    value: true,
    default: true,
    kind: "boolean",
    group: "metadata",
    scope: "movie",
  });
  stub = installFetch(
    handlerFor((call) =>
      call.method === "GET" && call.url === "/api/settings"
        ? json(settingsResponse([movieQuality, movieNfo]))
        : null,
    ),
  );

  window.history.replaceState(null, "", "/settings#setting-media.movie.quality.profile");
  try {
    render(<SettingsPage />);
    const select = await screen.findByLabelText<HTMLSelectElement>("Profile");
    await waitFor(() => assert.equal(document.activeElement, select));
    assert.equal(screen.getByRole("button", { name: "Movies" }).getAttribute("aria-pressed"), "true");
    assert.ok(screen.getByRole("heading", { name: "Library & quality" }));
    const first = new URLSearchParams(window.location.search);
    assert.equal(first.get("scope"), "movie");
    assert.equal(first.get("category"), "media");
    cleanup();

    window.history.replaceState(
      null,
      "",
      "/settings?scope=movie&category=media#setting-media.movie.metadata.nfo",
    );
    render(<SettingsPage />);
    assert.ok(await screen.findByRole("heading", { name: "Metadata & artwork" }));
    assert.ok(document.querySelector('[data-setting="media.movie.metadata.nfo"]'));
    assert.equal(new URLSearchParams(window.location.search).get("category"), "metadata");
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("search does not offer a disabled media scope as a match hint", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json({
          ...settingsResponse([DELETE_FILES, CHART_WEIGHT]),
          enabledMediaTypes: ["movie"],
        });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  const filter = await screen.findByRole("searchbox", { name: "Find a setting" });
  fireEvent.change(filter, { target: { value: "chart weight" } });
  await screen.findByText("Nothing matches");
  assert.equal(screen.queryByRole("button", { name: /Music \(/ }), null);
  assert.doesNotMatch(document.body.textContent ?? "", /Also in/);
  assertNoForbiddenText();
});

test("an invalid-only draft counts as unsaved and can be discarded", async () => {
  stub = installFetch(
    handlerFor((call) =>
      call.method === "GET" && call.url === "/api/settings"
        ? json(settingsResponse([STALL_HOURS]))
        : null,
    ),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  const input = await screen.findByLabelText<HTMLInputElement>("Stall hours");
  fireEvent.change(input, { target: { value: "999" } });
  await screen.findByText("Must be at most 1 week (168 hours).");

  const bar = screen.getByRole("region", { name: "Unsaved settings" });
  assert.match(bar.textContent ?? "", /1 unsaved change/);
  assert.match(bar.textContent ?? "", /1 value needs attention before saving/);
  assert.equal(
    within(bar).getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled,
    true,
  );

  fireEvent.click(within(bar).getByRole("button", { name: "Discard" }));
  await waitFor(() => assert.equal(input.value, "1"));
  assert.equal(screen.queryByText("Must be at most 1 week (168 hours)."), null);
  assert.match(bar.textContent ?? "", /No unsaved changes/);
  assertNoForbiddenText();
});

test("a boolean is a switch and Save sends the boolean, not the string", async () => {
  const patch = pendingResponse();
  let saved = false;
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(
          settingsResponse([{ ...DELETE_FILES, value: saved, isOverride: saved }]),
        );
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        sent = (call.body as { updates: unknown }).updates;
        saved = true;
        return patch.promise;
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();

  const toggle = await screen.findByRole("switch", {
    name: "Delete files after import",
  });
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  assert.ok(document.querySelector("input[type=checkbox]") === null, "the boolean is not a checkbox");

  fireEvent.click(toggle);
  assert.equal(toggle.getAttribute("aria-checked"), "true");

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  assert.match(save.textContent ?? "", /Save \(1\)/);
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, [
      { key: "downloads.delete_files_after_import", value: true },
    ]),
  );
  const updates = sent as { value: unknown }[];
  assert.equal(typeof updates[0]?.value, "boolean", "a string \"true\" would be refused by the server");
  assert.ok(typeof updates[0]?.value !== "string");

  patch.resolve(json({ changed: ["downloads.delete_files_after_import"] }));

  await screen.findByText("Saved 1 setting.");
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), true));
  assertNoForbiddenText();
});

test("an enum renders a select whose options are exactly the server values", async () => {
  const patch = pendingResponse();
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([IMPORT_MODE]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        sent = (call.body as { updates: unknown }).updates;
        return patch.promise;
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail(/^Downloads & import/);

  const select = (await screen.findByLabelText<HTMLSelectElement>("Import mode"));
  assert.equal(select.tagName, "SELECT");
  assert.deepEqual(
    [...select.options].map((option) => option.value),
    ["dry-run", "apply"],
    "the control never widens the closed set the server accepts",
  );

  fireEvent.change(select, { target: { value: "apply" } });
  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() => assert.deepEqual(sent, [{ key: "import.mode", value: "apply" }]));
  patch.resolve(json({ changed: ["import.mode"] }));
  await screen.findByText("Saved 1 setting.");
  assertNoForbiddenText();
});

test("a number is a bounded field with its unit, and an out-of-range value disables Save", async () => {
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([STALL_HOURS]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        sent = (call.body as { updates: unknown }).updates;
        return json({ changed: ["downloads.stall_hours"] });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();

  const input = (await screen.findByLabelText<HTMLInputElement>("Stall hours"));
  const unit = screen.getByRole<HTMLSelectElement>("combobox", { name: "Stall hours unit" });
  assert.equal(input.value, "1", "24 hours reads as one day");
  assert.equal(unit.value, "days");
  assert.deepEqual(
    [...unit.options].map((option) => option.value),
    ["hours", "days", "weeks"],
    "the selector offers the stored unit and larger ones that fit the ceiling",
  );
  assert.ok(
    screen.getByText(/Allowed: 1 hour – 1 week/) !== null,
    "the declared bounds are shown in human units, not just a type=number",
  );

  const save = screen.getByRole("button", { name: /^Save/ });
  assert.equal(save.hasAttribute("disabled"), true, "nothing is dirty yet");

  fireEvent.change(input, { target: { value: "999" } });

  await waitFor(() => assert.equal(input.getAttribute("aria-invalid"), "true"));
  await screen.findByText("Must be at most 1 week (168 hours).");
  assert.equal(save.hasAttribute("disabled"), true, "an out-of-range draft cannot be saved");
  assert.match(save.textContent ?? "", /^Save$/);

  fireEvent.change(input, { target: { value: "2" } });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);
  await waitFor(() => assert.deepEqual(sent, [{ key: "downloads.stall_hours", value: 48 }]));
  const updates = sent as { value: unknown }[];
  assert.equal(typeof updates[0]?.value, "number");
  assertNoForbiddenText();
});

test("a free-text field declares text and still submits the string", async () => {
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        sent = (call.body as { updates: unknown }).updates;
        return json({ changed: ["general.instance_name"] });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Server");

  const input = (await screen.findByLabelText<HTMLInputElement>("Instance name"));
  assert.equal(input.type, "text", "a free-text setting is still declared text");

  fireEvent.change(input, { target: { value: "Home" } });
  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "general.instance_name", value: "Home" }]),
  );
  assertNoForbiddenText();
});

test("taste rows link to /taste and this page never patches them", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([CHART_WEIGHT, PREFERRED, SEEDS]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await screen.findByRole("button", { name: "Music" });
  fireEvent.click(screen.getByRole("button", { name: "Music" }));

  const weight = (await screen.findByLabelText<HTMLInputElement>("Chart weight"));
  assert.equal(weight.value, "1");
  fireEvent.click(category(/^Taste/));
  await screen.findByText("preferred_genres");
  const links = screen.getAllByRole("link", { name: "Edit on Taste" });
  assert.equal(links.length, 2, "every taste row links to its one editor");
  for (const link of links) assert.equal(link.getAttribute("href"), "/taste");

  assert.match(
    document.body.textContent ?? "",
    /2 genres weighted: metal 4, doom 2/,
    "the summary counts the weights instead of offering a second editor",
  );
  assert.match(document.body.textContent ?? "", /1 artist id:/);

  assert.ok(
    document.querySelector("textarea") === null,
    "the opaque genre map is not a JSON textarea on this page",
  );
  assert.ok(
    stub.calls.every((call) => !(call.method === "PATCH" && call.url === "/api/settings")),
    "no PATCH is attempted for a taste key from this page",
  );

  assert.equal(screen.queryByRole("textbox", { name: "Chart weight" }), null);
  assertNoForbiddenText();
});

test("a map uses the row editor, never a JSON textarea", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([CHANNEL_LABELS]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await screen.findByRole("button", { name: "Music" });
  fireEvent.click(screen.getByRole("button", { name: "Music" }));

  await screen.findByText("radio.station_labels");
  await screen.findByRole("button", { name: "Add row" });
  assert.equal(screen.getByDisplayValue("Main").tagName, "INPUT");
  assert.ok(document.querySelector("textarea") === null, "rows are the default, JSON is not");

  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  const key = screen.getByLabelText<HTMLInputElement>("Key 2");
  fireEvent.click(screen.getByRole("button", { name: "Shared" }));
  assert.equal(screen.queryByRole("button", { name: "Add row" }), null, "hidden editors are inaccessible");
  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  assert.equal(screen.getByRole("textbox", { name: "Key 2" }), key, "the uncommitted row survives");
  fireEvent.change(key, { target: { value: "2" } });
  const value = screen.getByLabelText<HTMLInputElement>("Value for 2");
  fireEvent.change(value, { target: { value: "Second" } });

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  assert.match(save.textContent ?? "", /Save \(1\)/);
  assertNoForbiddenText();
});

function srStation(id: string, name: string) {
  return {
    ref: `sr:${id}`,
    source: "sr",
    id,
    name,
    country: "SE",
    language: "sv",
    type: "Rikskanal",
    tags: [],
    homepage: "",
  };
}

const RADIO_SOURCES = [
  {
    id: "sr",
    label: "Sveriges Radio",
    countries: ["SE"],
    catalogue: true,
    evidence: true,
  },
  {
    id: "radio-browser",
    label: "Radio Browser",
    countries: [],
    catalogue: true,
    evidence: false,
  },
];

const DISCOVER_OPTIONS = {
  regions: [{ code: "SE", name: "Sweden" }],
  languages: [{ code: "sv-SE", name: "Swedish" }],
  source: "builtin",
};

test("radio stations are picked by name and labels stay in sync", async () => {
  let sent: unknown = null;

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(
          settingsResponse([RADIO_STATIONS, RADIO_LABELS, RADIO_COUNTRY, RADIO_LANGUAGE]),
        );
      }
      if (call.method === "GET" && call.url === "/api/radio/sources") {
        return json({ sources: RADIO_SOURCES });
      }
      if (call.method === "GET" && call.url === "/api/discover/options") {
        return json(DISCOVER_OPTIONS);
      }
      if (call.method === "GET" && call.url.startsWith("/api/radio/resolve")) {
        const url = new URL(call.url, "http://localhost");
        const refs = (url.searchParams.get("refs") ?? "").split(",");
        const all = [srStation("164", "P3"), srStation("132", "P1")];
        return json({
          stations: all.filter((station) => refs.includes(station.ref)),
          failures: [],
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/radio/stations")) {
        return json({
          source: "sr",
          stations: [srStation("164", "P3"), srStation("132", "P1")],
        });
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        sent = (call.body as { updates: unknown }).updates;
        return json({ changed: ["radio.stations", "radio.station_labels"] });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await screen.findByRole("button", { name: "Music" });
  fireEvent.click(screen.getByRole("button", { name: "Music" }));

  await screen.findByRole("list", { name: "Selected radio stations" });
  assert.ok(screen.getByRole("button", { name: "Remove P3" }));
  assert.equal(
    screen.queryByRole("button", { name: "Add row" }),
    null,
    "the label map is not a raw row grid",
  );
  assert.ok(document.querySelector("textarea") === null, "no JSON escape hatch is shown");

  await screen.findByRole("list", { name: "Station directory results" });
  const stationsCall = stub.calls.find((call) => call.url.startsWith("/api/radio/stations"));
  assert.match(stationsCall?.url ?? "", /source=sr&country=SE&language=sv/);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await screen.findByRole("button", { name: "Remove P1" });

  fireEvent.click(screen.getByRole("button", { name: "Remove P3" }));
  await waitFor(() =>
    assert.equal(screen.queryByRole("button", { name: "Remove P3" }), null),
  );

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  assert.match(save.textContent ?? "", /Save \(2\)/);
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, [
      { key: "radio.stations", value: ["sr:132"] },
      {
        key: "radio.station_labels",
        value: { "sr:132": "P1" },
      },
    ]),
  );
  await screen.findByText("Saved 2 settings.");
  assertNoForbiddenText();
});

test("radio labels still render selected stations when the directory fails", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(
          settingsResponse([RADIO_STATIONS, RADIO_LABELS, RADIO_COUNTRY, RADIO_LANGUAGE]),
        );
      }
      if (call.method === "GET" && call.url === "/api/discover/options") {
        return json(DISCOVER_OPTIONS);
      }
      if (call.method === "GET" && call.url === "/api/radio/sources") {
        return json({ error: { message: "provider unavailable" } }, 503, "Service Unavailable");
      }
      if (call.method === "GET" && call.url.startsWith("/api/radio/resolve")) {
        return json({ stations: [srStation("164", "P3")], failures: [] });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await screen.findByRole("button", { name: "Music" });
  fireEvent.click(screen.getByRole("button", { name: "Music" }));

  await screen.findByText(/Radio sources could not be loaded/);
  const list = await screen.findByRole("list", { name: "Selected radio stations" });
  assert.ok(within(list).getByText("P3"));
  assert.ok(screen.getByRole("button", { name: "Remove P3" }));
  assertNoForbiddenText();
});

test("a cross-field 400 lights both rows it implicates", async () => {
  const message = "downloads.fail_hours must exceed downloads.stall_hours";

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([STALL_HOURS, FAIL_HOURS]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        return json(
          { error: { message: "invalid settings", details: [{ path: "downloads.fail_hours", message }] } },
          400,
          "Bad Request",
        );
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();

  const failInput = (await screen.findByLabelText<HTMLInputElement>("Fail hours"));
  fireEvent.change(failInput, { target: { value: "12" } });

  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  const summary = await screen.findByText(/Nothing was written/);
  const summaryAlert = summary.closest('[role="alert"]');
  assert.ok(summaryAlert, "the summary announces the refusal");
  assert.ok(summaryAlert.textContent?.includes(message));
  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  fireEvent.click(screen.getByRole("button", { name: "Shared" }));
  // The row the path named and the row it must exceed are both marked.
  const rowAlerts = screen.getAllByRole("alert").filter((element) => element.closest("[data-setting]"));
  assert.equal(rowAlerts.length, 2, "only the two implicated rows carry inline alerts");
  for (const key of ["downloads.fail_hours", "downloads.stall_hours"]) {
    const row = document.querySelector(`[data-setting="${key}"]`);
    assert.ok(row !== null, `${key} rendered`);
    assert.equal(row.querySelector('[role="alert"]')?.textContent, message, `${key} is lit`);
  }
  assertNoForbiddenText();
});

test("Reset clears that setting without losing a draft in another row", async () => {
  let reset = false;
  const rows = (): SettingsDescription[] => [
    reset ? { ...MIN_SCORE, value: MIN_SCORE.default, isOverride: false } : MIN_SCORE,
    INSTANCE_NAME,
  ];

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse(rows()));
      }
      if (call.method === "DELETE" && call.url === "/api/settings/min_score") {
        reset = true;
        return json({ reset: true, key: "min_score", settings: rows() });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Server");

  const name = await screen.findByLabelText<HTMLInputElement>("Instance name");
  fireEvent.change(name, { target: { value: "Unsaved instance name" } });
  fireEvent.click(category(/^Media/));
  await screen.findByText("Override");
  fireEvent.click(screen.getByRole("button", { name: "Reset Minimum score" }));

  await waitFor(() =>
    assert.ok(
      stub?.calls.some(
        (call) => call.method === "DELETE" && call.url === "/api/settings/min_score",
      ),
    ),
  );
  await screen.findByText("Reset min_score to its default.");
  await waitFor(() => assert.ok(screen.queryByText("Override") === null));
  assert.equal(screen.getByLabelText<HTMLInputElement>("Minimum score").value, "5");
  assert.ok(screen.getByRole("button", { name: "Save (1)" }));
  assert.ok(
    screen.queryByRole("button", { name: /^Reset / }) === null,
    "the reset control is gone once nothing is overridden",
  );
  await openRail(/^Server/);
  assert.equal(screen.getByLabelText<HTMLInputElement>("Instance name").value, "Unsaved instance name");

  fireEvent.click(category("Audit trail"));
  await waitFor(() => {
    const table = document.querySelector("table");
    assert.ok(table !== null, "the audit table opens from the category rail");
    assert.match(table.textContent ?? "", /min_score/);
    assert.match(table.textContent ?? "", /admin/);
  });
  assertNoForbiddenText();
});

test("Overview and Server hold the setup link and the backup tools, not every page", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME, DELETE_FILES]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await screen.findByRole("heading", { name: "Finish setup" });

  const nav = screen.getByRole("navigation", { name: "Settings categories" });
  assert.ok(within(nav).getByRole("button", { name: "Overview" }));
  assert.ok(within(nav).getByRole("button", { name: "Audit trail" }));
  assert.equal(
    within(nav).queryByRole("button", { name: "Settings tools" }),
    null,
    "the catch-all tools pane is gone",
  );
  assert.equal(
    screen.queryByRole("heading", { name: "Audit trail" }),
    null,
    "the audit table is not stacked beneath the default page",
  );
  assert.equal(
    screen.getByRole("link", { name: "Setup wizard" }).getAttribute("href"),
    "/setup",
    "the restartable setup wizard lives on the Overview",
  );
  assert.equal(screen.queryByRole("button", { name: "Export settings" }), null);

  fireEvent.click(within(nav).getByRole("button", { name: "Server" }));
  await screen.findByRole("heading", { name: "Instance identity" });
  assert.ok(await screen.findByRole("button", { name: "Export settings" }));
  assert.match(document.body.textContent ?? "", /Encryption at rest/);
  assert.equal(screen.queryByRole("heading", { name: "Audit trail" }), null);

  fireEvent.click(within(nav).getByRole("button", { name: "Audit trail" }));
  await screen.findByRole("heading", { name: "Audit trail" });
  await waitFor(() => assert.ok(document.querySelector("table")));

  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  assert.ok(
    screen.getByRole("button", { name: "Audit trail" }),
    "the rail keeps the maintenance panes on a scope with no settings",
  );
  assert.ok(await screen.findByText("No settings in this scope"));
});

test("Online lookups is a Settings category with credentials and a probe, opened by the old lookup redirect", async () => {
  const tmdbKey = setting({
    key: "lookups.tmdb_api_key",
    value: null,
    default: "",
    kind: "text",
    writeOnly: true,
    hidden: true,
    allowEmpty: true,
    isOverride: true,
    group: "lookups",
  });
  const probes: FetchCall[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME, tmdbKey]));
      }
      if (call.method === "POST" && call.url === "/api/metadata/providers/tmdb/probe") {
        probes.push(call);
        return json({ provider: "tmdb", ok: true, status: 200, reason: null });
      }
      if (call.method === "GET" && call.url === "/api/diagnostics") {
        return json({
          fingerprint: {
            configured: "fpcalc",
            enabled: true,
            path: "/usr/bin/fpcalc",
            version: "fpcalc version 1.5.1",
            reason: null,
          },
        });
      }
      return null;
    }),
  );
  window.history.replaceState(null, "", "/settings?category=lookups");
  try {
    render(<SettingsPage />);
    await screen.findByLabelText("TMDb credential");
    const redirected = new URLSearchParams(window.location.search);
    assert.equal(redirected.get("scope"), "shared");
    assert.equal(redirected.get("category"), "providers");
    assert.equal(redirected.get("tab"), "metadata", "the redirect category is applied and kept");
    assert.ok(screen.getByRole("heading", { name: "Online lookups" }));
    const providerTabs = within(screen.getByRole("group", { name: "Provider settings" }));
    assert.ok(providerTabs.getByRole("button", { name: "Metadata", pressed: true }));
    assert.equal(screen.queryByRole("button", { name: "Skip for now" }), null);
    assert.equal(screen.queryByText("lookups.tmdb_api_key"), null, "the hidden key has no duplicate row");
    assert.match(
      (await screen.findByTestId("fingerprint-tool")).textContent ?? "",
      /Fingerprint tool ready: fpcalc version 1\.5\.1 \(\/usr\/bin\/fpcalc\)/,
    );
    const tmdbRow = screen
      .getByLabelText("TMDb credential")
      .closest<HTMLElement>("[data-lookup]");
    assert.ok(tmdbRow);
    fireEvent.click(within(tmdbRow).getByRole("button", { name: "Test" }));
    await screen.findByText("Answered (200)");
    assert.equal(probes.length, 1);
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("the MusicBrainz API address saves only an absolute http(s) URL and clears back to the official host", async () => {
  const tmdbKey = setting({
    key: "lookups.tmdb_api_key",
    value: null,
    default: "",
    kind: "text",
    writeOnly: true,
    hidden: true,
    allowEmpty: true,
    isOverride: true,
    group: "lookups",
  });
  const mbAddress = setting({
    key: "lookups.musicbrainz_base_url",
    value: "",
    default: "",
    kind: "text",
    hidden: true,
    allowEmpty: true,
    group: "lookups",
  });
  const sent: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME, tmdbKey, mbAddress]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        sent.push((call.body as { updates: unknown }).updates);
        return json({ changed: ["lookups.musicbrainz_base_url"] });
      }
      if (call.method === "GET" && call.url === "/api/diagnostics") {
        return json({
          fingerprint: {
            configured: "fpcalc",
            enabled: true,
            path: null,
            version: null,
            reason: null,
          },
        });
      }
      return null;
    }),
  );
  window.history.replaceState(null, "", "/settings?category=lookups");
  try {
    render(<SettingsPage />);
    const input = (await screen.findByLabelText<HTMLInputElement>("MusicBrainz API address"));
    assert.equal(input.value, "");
    assert.equal(input.placeholder, "https://musicbrainz.org/ws/2");
    assert.ok(screen.getByText("Official host"));

    fireEvent.change(input, { target: { value: "not a url" } });
    await screen.findByText(/Enter an absolute http\(s\) URL/);
    assert.equal(
      (screen.getByRole<HTMLButtonElement>("button", { name: "Save address" })).disabled,
      true,
      "an invalid address cannot be saved",
    );

    fireEvent.change(input, { target: { value: "https://mirror.test/ws/2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save address" }));
    await screen.findByText("Saved the MusicBrainz API address. The next lookup uses it.");
    assert.deepEqual(sent, [
      [
        {
          key: "lookups.musicbrainz_base_url",
          value: "https://mirror.test/ws/2",
          note: "set from Settings → Connections → Metadata",
        },
      ],
    ]);
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("each lookup row tests a typed key against its probe and saves only that key", async () => {
  const fanart = setting({
    key: "lookups.fanarttv_api_key",
    value: "",
    default: "",
    kind: "text",
    writeOnly: true,
    hidden: true,
    allowEmpty: true,
    isOverride: false,
    group: "lookups",
  });
  const probes: FetchCall[] = [];
  const patches: FetchCall[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([fanart]));
      }
      if (call.method === "POST" && call.url === "/api/metadata/providers/fanarttv/probe") {
        probes.push(call);
        return json({ provider: "fanarttv", ok: true, status: 200, reason: null });
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        patches.push(call);
        return json({ changed: ["lookups.fanarttv_api_key"] });
      }
      if (call.method === "GET" && call.url === "/api/diagnostics") {
        return json({
          fingerprint: {
            configured: "fpcalc",
            enabled: false,
            path: null,
            version: null,
            reason: "disabled",
          },
        });
      }
      return null;
    }),
  );
  window.history.replaceState(null, "", "/settings?category=lookups");
  try {
    render(<SettingsPage />);
    const input = (await screen.findByLabelText<HTMLInputElement>("Fanart.tv API key"));
    const row = input.closest<HTMLElement>("[data-lookup]");
    assert.ok(row);
    const testButton = within(row).getByRole<HTMLButtonElement>("button", { name: "Test" });
    const saveButton = within(row).getByRole<HTMLButtonElement>("button", { name: "Save" });
    assert.equal(testButton.disabled, true, "an empty row has nothing to test");
    assert.equal(saveButton.disabled, true, "an empty row has nothing to save");

    fireEvent.change(input, { target: { value: "fanart-typed-key" } });
    assert.equal(testButton.disabled, false);
    fireEvent.click(testButton);
    assert.ok(await within(row).findByText("Answered (200)"));
    assert.deepEqual(probes[0]?.body, { key: "fanart-typed-key" });

    fireEvent.click(saveButton);
    await waitFor(() => assert.equal(patches.length, 1));
    assert.deepEqual(patches[0]?.body, {
      updates: [
        {
          key: "lookups.fanarttv_api_key",
          value: "fanart-typed-key",
          note: "set from Settings → Connections → Metadata",
        },
      ],
    });
    await screen.findByText("Saved Fanart.tv API key.");
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("typing during the post-save refresh keeps the next draft, even on the same row", async () => {
  const refresh = pendingResponse();
  let written = false;
  const acceptedName = { ...INSTANCE_NAME, value: "Saved instance name", isOverride: true };
  stub = installFetch(handlerFor((call) => {
    if (call.method === "GET" && call.url === "/api/settings") {
      return written ? refresh.promise : json(settingsResponse([INSTANCE_NAME, STALL_HOURS]));
    }
    if (call.method === "PATCH" && call.url === "/api/settings") {
      assert.deepEqual(call.body, { updates: [{ key: INSTANCE_NAME.key, value: acceptedName.value }] });
      written = true;
      return json({ changed: [INSTANCE_NAME.key], settings: [acceptedName, STALL_HOURS] });
    }
    return null;
  }));

  render(<SettingsPage />);
  await openRail("Server");
  const name = await screen.findByLabelText<HTMLInputElement>("Instance name");
  fireEvent.change(name, { target: { value: acceptedName.value } });
  fireEvent.click(screen.getByRole("button", { name: "Save (1)" }));
  await screen.findByText("Saved 1 setting.");
  assert.equal(name.value, "Saved instance name", "the accepted value does not flash back before refresh");
  fireEvent.change(name, { target: { value: "Typed during refresh" } });
  refresh.resolve(json(settingsResponse([acceptedName, { ...STALL_HOURS, value: 36 }])));
  await openDownloadsPolicy();
  await screen.findByDisplayValue("1.5");
  assert.equal(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Stall hours unit" }).value,
    "days",
  );
  await openRail(/^Server/);
  assert.equal(screen.getByLabelText<HTMLInputElement>("Instance name").value, "Typed during refresh");
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Save (1)" }).disabled, false);
});

test("a configured write-only setting stays blank and supports replace and clear", async () => {
  const key = "notifications.webhook_url";
  const replacement = "https://hooks.example.test/private/fixture-webhook";
  let configured = true;
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([setting({
          key,
          group: "notifications",
          value: configured ? null : "",
          default: "",
          isOverride: configured,
          allowEmpty: true,
          writeOnly: true,
        })]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        assert.deepEqual(call.body, { updates: [{ key, value: replacement }] });
        return json({ changed: [key] });
      }
      if (call.method === "DELETE" && call.url === `/api/settings/${key}`) {
        configured = false;
        return json({ reset: true, key });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail(/^Connections/);
  const input = (await screen.findByLabelText<HTMLInputElement>("Webhook URL"));
  const save = screen.getByRole("button", { name: /^Save/ });
  assert.equal(input.type, "password");
  assert.equal(input.value, "");
  assert.equal(save.hasAttribute("disabled"), true, "an untouched secret does not clear on save");
  await screen.findByText("Configured", { exact: true });

  fireEvent.change(input, { target: { value: replacement } });
  fireEvent.change(input, { target: { value: "" } });
  assert.equal(save.hasAttribute("disabled"), true, "erasing the replacement does not submit a clear");
  fireEvent.change(input, { target: { value: replacement } });
  fireEvent.click(save);
  await screen.findByText("Saved 1 setting.");
  assert.equal(input.value, "");

  fireEvent.click(screen.getByRole("button", { name: "Clear Webhook URL" }));
  await screen.findByText("Not configured", { exact: true });
  assert.equal(screen.queryByRole("button", { name: "Clear Webhook URL" }), null);
});

test("Online lookups names an unavailable fingerprint tool beside the toggle", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME]));
      }
      if (call.method === "GET" && call.url === "/api/diagnostics") {
        return json({
          fingerprint: {
            configured: "fpcalc",
            enabled: true,
            path: null,
            version: null,
            reason: '`library.fingerprint_command` is "fpcalc", which was not found',
          },
        });
      }
      return null;
    }),
  );
  window.history.replaceState(null, "", "/settings?category=lookups");
  try {
    render(<SettingsPage />);
    const status = await screen.findByTestId("fingerprint-tool");
    assert.match(status.textContent ?? "", /Fingerprint tool not found/);
    assert.match(status.textContent ?? "", /Untagged music will not be fingerprinted/);
    assert.ok(within(status).getByRole("link", { name: "Open Diagnostics" }));
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("hidden library internals stay off the rows while the writer switch lives under Metadata & artwork", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([FINGERPRINT_COMMAND, WRITE_METADATA]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Media");
  await screen.findByText("library.write_metadata");
  assert.ok(screen.getByRole("heading", { name: "Metadata & artwork" }));
  assert.equal(
    document.querySelector('[data-setting="library.fingerprint_command"]'),
    null,
    "the hidden fingerprint command has no generic row",
  );
  const open = screen.getByRole("link", { name: "Open Metadata & artwork" });
  assert.equal(open.getAttribute("href"), "/library?panel=metadata");

  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  await screen.findByText("No settings in this scope");
});

test("a setting with a dedicated editor is left out of the generic Settings page", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([DELETE_FILES, LIDARR_URL]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  fireEvent.click(screen.getByRole("button", { name: "Music" }));

  await screen.findByText("No settings in this scope");
  assert.equal(
    document.querySelector('[data-setting="library.lidarr_url"]'),
    null,
    "the hidden leaf has no row here",
  );
  assert.equal(screen.queryByText(/Lidarr/i), null, "Settings never names the import source");
});

test("a media scope with no keys shows the honest empty card, not invented rows", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([DELETE_FILES]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);

  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  fireEvent.click(screen.getByRole("button", { name: "Movies" }));

  await screen.findByText("No movie-specific settings yet");
  assert.match(
    document.body.textContent ?? "",
    /Every setting is shared for now; nothing in this scope is separate yet/,
  );
  assert.equal(
    document.querySelector('[data-setting="downloads.delete_files_after_import"]'),
    null,
    "a shared row does not leak into the movie tab",
  );
  assertNoForbiddenText();
});

test("changing scope and category writes the location into the URL", async () => {
  const movieQuality = setting({
    key: "media.movie.quality.profile",
    value: "any",
    default: "any",
    kind: "enum",
    values: ["any", "bluray-1080p"],
    group: "media",
    scope: "movie",
  });
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([DELETE_FILES, movieQuality]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");

  fireEvent.click(screen.getByRole("button", { name: "Movies" }));
  await waitFor(() =>
    assert.equal(new URLSearchParams(window.location.search).get("scope"), "movie"),
  );
  fireEvent.click(category("Library & quality"));
  await waitFor(() => {
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "movie");
    assert.equal(params.get("category"), "media");
  });
  assertNoForbiddenText();
});

test("each setting row shows its scope badge", async () => {
  const movieQuality = setting({
    key: "media.movie.quality.profile",
    value: "any",
    default: "any",
    kind: "enum",
    values: ["any"],
    group: "media",
    scope: "movie",
  });
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([DELETE_FILES, movieQuality]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  const sharedRow = await screen.findByText("downloads.delete_files_after_import");
  assert.match(
    sharedRow.closest("[data-setting]")?.textContent ?? "",
    /Shared/,
    "a shared row carries its scope badge",
  );
  fireEvent.click(screen.getByRole("button", { name: "Movies" }));
  await screen.findByText("media.movie.quality.profile");
  assert.match(
    document.querySelector('[data-setting="media.movie.quality.profile"]')?.textContent ?? "",
    /Movies/,
    "a media row carries its scope badge",
  );
});

test("a disabled media scope in the URL explains that it is not enabled", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json({
          ...settingsResponse([DELETE_FILES]),
          enabledMediaTypes: ["movie"],
        });
      }
      return null;
    }),
  );
  window.history.replaceState(null, "", "/settings?scope=music");
  try {
    render(<SettingsPage />);
    assert.ok(await screen.findByText("Music is not enabled"));
    assert.equal(
      new URLSearchParams(window.location.search).get("scope"),
      "music",
      "the requested scope stays in the URL rather than falling back silently",
    );
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("a disabled media type has no settings tab, and its scope is not selected", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json({
          ...settingsResponse([DELETE_FILES]),
          enabledMediaTypes: ["movie"],
        });
      }
      return null;
    }),
  );

  render(<SettingsPage />);

  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  assert.ok(screen.getByRole("button", { name: "Movies" }), "an enabled type keeps its tab");
  assert.ok(screen.getByRole("button", { name: "Shared" }), "shared never hides");
  assert.equal(
    screen.queryByRole("button", { name: "Music" }),
    null,
    "music is disabled, so its tab is gone",
  );
  assert.equal(screen.queryByRole("button", { name: "TV" }), null, "tv is disabled too");
  assertNoForbiddenText();
});

test("an absent enabled list shows every tab, because unknown is not disabled", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([DELETE_FILES]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);

  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  for (const label of ["Shared", "Music", "Movies", "TV"]) {
    assert.ok(screen.getByRole("button", { name: label }), `${label} is still a tab`);
  }
  assertNoForbiddenText();
});

test("a timezone is a picker of IANA zones, not a free-text box", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([TIMEZONE]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Server");

  const picker = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Time zone" });
  assert.equal(picker.value, "Europe/Stockholm", "the stored zone is selected");
  assert.ok(
    [...picker.options].some((option) => option.value === "Europe/Stockholm"),
    "the stored zone is one of the options",
  );
  assert.equal(
    document.querySelector('input[type="text"][value="Europe/Stockholm"]'),
    null,
    "no free-text box carries the zone",
  );
  assertNoForbiddenText();
});

test("search and Changed only span categories but never cross the selected scope", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(
          settingsResponse([INSTANCE_NAME, DELETE_FILES, MIN_SCORE, CHART_WEIGHT]),
        );
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openRail("Server");
  await screen.findByRole("textbox", { name: "Instance name" });
  assert.equal(category(/^Server/).getAttribute("aria-current"), "true");
  assert.equal(screen.queryByRole("switch", { name: "Delete files after import" }), null);
  assert.equal(screen.queryByRole("textbox", { name: "Minimum score" }), null);
  fireEvent.click(category(/^Media/));

  const filter = screen.getByRole<HTMLInputElement>("searchbox", { name: "Find a setting" });
  fireEvent.change(filter, { target: { value: "delete files" } });
  assert.match(screen.getByText(/^1 setting in Shared/).textContent ?? "", /matching “delete files”/);
  assert.ok(screen.getByRole("switch", { name: "Delete files after import" }));
  assert.equal(screen.queryByRole("textbox", { name: "Instance name" }), null);

  fireEvent.click(screen.getByRole("switch", { name: "Changed only" }));
  assert.ok(screen.getByText("Nothing matches"));
  assert.ok(screen.getByText(/turn off Changed only to include defaults/));

  fireEvent.change(filter, { target: { value: "" } });
  assert.ok(screen.getByRole("textbox", { name: "Minimum score" }));
  assert.equal(screen.queryByRole("switch", { name: "Delete files after import" }), null);

  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  assert.ok(screen.getByText("No changed settings"));
  fireEvent.click(screen.getByRole("switch", { name: "Changed only" }));
  fireEvent.change(filter, { target: { value: "chart weight" } });
  assert.ok(screen.getByRole("textbox", { name: "Chart weight" }));
  fireEvent.click(screen.getByRole("button", { name: "Shared" }));
  assert.ok(screen.getByText("Nothing matches"));
  assert.equal(screen.queryByRole("textbox", { name: "Chart weight" }), null);
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  assert.equal(category(/^Media/).getAttribute("aria-current"), "true");
  assert.ok(screen.getByRole("textbox", { name: "Minimum score" }));
  assertNoForbiddenText();
});

test("an invalid numeric draft follows the setting through category, scope and filter changes", async () => {
  stub = installFetch(
    handlerFor((call) =>
      call.method === "GET" && call.url === "/api/settings"
        ? json(settingsResponse([INSTANCE_NAME, STALL_HOURS, CHART_WEIGHT]))
        : null,
    ),
  );

  render(<SettingsPage />);
  await openRail("Server");
  const name = await screen.findByRole("textbox", { name: "Instance name" });
  fireEvent.change(name, { target: { value: "Unsaved name" } });
  await openDownloadsPolicy();
  fireEvent.change(screen.getByRole("textbox", { name: "Stall hours" }), { target: { value: "999" } });

  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  assert.ok(screen.getByRole<HTMLButtonElement>("button", { name: "Save (1)" }).disabled);
  fireEvent.click(screen.getByRole("button", { name: "Show Stall hours" }));
  const stall = screen.getByRole<HTMLInputElement>("textbox", { name: "Stall hours" });
  assert.equal(document.activeElement, stall, "the recovery action focuses the invalid setting");
  assert.equal(stall.value, "999");
  assert.equal(stall.getAttribute("aria-invalid"), "true");

  await openRail(/^Server/);
  fireEvent.click(screen.getByRole("switch", { name: "Changed only" }));
  assert.equal(screen.getByRole<HTMLInputElement>("textbox", { name: "Stall hours" }).value, "999");
  assert.equal(screen.getByRole<HTMLInputElement>("textbox", { name: "Instance name" }).value, "Unsaved name");
  assert.ok(screen.getByText("Must be at most 1 week (168 hours)."));
  fireEvent.change(screen.getByRole("textbox", { name: "Stall hours" }), { target: { value: "3" } });
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Save (2)" }).disabled, false);
});

test("a long audit value shows its start and opens to the whole value", async () => {
  const mappings = Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [`/mnt/library/${index}`, `/data/library/${index}`]),
  );
  const settingsRead = handlerFor((call) =>
    call.method === "GET" && call.url === "/api/settings"
      ? json(settingsResponse([INSTANCE_NAME]))
      : null,
  );
  stub = installFetch((call) =>
    call.url === "/api/settings/history?limit=15"
      ? json({ changes: [{ ...HISTORY, id: 12, key: "import.path_map", before: {}, after: mappings }] })
      : settingsRead(call),
  );

  render(<SettingsPage />);
  await openRail("Server");
  await screen.findByLabelText("Instance name");
  fireEvent.click(category("Audit trail"));

  const summary = await screen.findByText(/^\{"\/mnt\/library\/0"/);
  assert.equal(summary.tagName, "SUMMARY");
  assert.ok((summary.textContent ?? "").endsWith("…"));
  assert.ok((summary.textContent ?? "").length < JSON.stringify(mappings).length);
  const whole = summary.parentElement?.querySelector("pre")?.textContent ?? "";
  assert.deepEqual(JSON.parse(whole), mappings);
  assert.ok(screen.getByText("{}"), "a short value still prints as stored");
  assertNoForbiddenText();
});

const ARTWORK_ENABLED = setting({
  key: "artwork.enabled",
  value: true,
  default: true,
  kind: "boolean",
  group: "artwork",
});

const ARTWORK_CEILING = setting({
  key: "artwork.max_total_mb",
  value: 4096,
  default: 4096,
  kind: "number",
  group: "artwork",
  unit: "megabytes",
  min: 64,
  max: 1_048_576,
});

test("artwork cache settings live inside Metadata & artwork, and old links open that category", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(settingsResponse([WRITE_METADATA, ARTWORK_ENABLED, ARTWORK_CEILING]));
      }
      return null;
    }),
  );

  window.history.replaceState(null, "", "/settings?category=artwork");
  try {
    render(<SettingsPage />);
    await screen.findByText("artwork.enabled");
    assert.ok(screen.getByRole("heading", { name: "Metadata & artwork" }));
    assert.ok(screen.getByRole("button", { name: "Media" }));
    assert.equal(
      screen.queryByRole("button", { name: "Artwork cache" }),
      null,
      "the cache settings are no longer a separate Settings category",
    );
    assert.ok(screen.getByRole("heading", { name: "Artwork cache" }));
    assert.ok(screen.getByText("Cache artwork locally"));
    assert.ok(screen.getByText("Cache size limit"));
    assert.ok(
      screen.getByText(/Status, fetching and pruning are in/, { exact: false }),
      "the cache status panel points to the Library page",
    );
    assert.ok(screen.getByRole("link", { name: "Library → Metadata & artwork" }));
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

const METRICS_ENABLED = setting({
  key: "metrics.enabled",
  value: false,
  default: false,
  kind: "boolean",
  group: "metrics",
});

test("the Prometheus metrics switch lives inside Logs & metrics, and old links open that category", async () => {
  stub = installFetch(
    handlerFor((call) =>
      call.url === "/api/settings" && call.method === "GET"
        ? json(settingsResponse([METRICS_ENABLED]))
        : null,
    ),
  );

  window.history.replaceState(null, "", "/settings?category=metrics");
  try {
    render(<SettingsPage />);
    await screen.findByText("metrics.enabled");
    assert.ok(screen.getByRole("heading", { name: "Logs & metrics" }));
    assert.ok(screen.getByRole("button", { name: "Server" }));
    assert.equal(
      screen.queryByRole("button", { name: "Metrics" }),
      null,
      "metrics is no longer a separate Settings category",
    );
    assert.ok(screen.getByText("Serve Prometheus metrics"));
    assert.ok(screen.getByRole("switch", { name: "Serve Prometheus metrics" }));
    assert.equal(new URL(window.location.href).searchParams.get("category"), "server");
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

const JOB_ENABLED = setting({
  key: "jobs.rss_sync_enabled",
  value: false,
  default: true,
  isOverride: true,
  kind: "boolean",
  group: "jobs",
});

const JOB_INTERVAL = setting({
  key: "jobs.rss_sync_interval_seconds",
  value: 900,
  default: 900,
  kind: "number",
  group: "jobs",
  unit: "seconds",
  min: 60,
  max: 86_400,
});

test("Scheduled tasks lists jobs as compact expandable rows with a side enable switch", async () => {
  const settingsRead = handlerFor((call) =>
    call.method === "GET" && call.url === "/api/settings"
      ? json(settingsResponse([JOB_ENABLED, JOB_INTERVAL]))
      : null,
  );
  stub = installFetch((call) => {
    if (call.url === "/api/jobs") {
      return json({
        running: false,
        stoppedAt: "2026-12-13T00:00:00.000Z",
        jobs: [
          {
            id: "rss-sync",
            label: "RSS sync",
            description: "Search every indexer.",
            schedule: { kind: "interval", everyMs: 900_000, cron: null },
            enabled: false,
            settings: {
              enabled: "jobs.rss_sync_enabled",
              intervalSeconds: "jobs.rss_sync_interval_seconds",
            },
            timeoutMs: null,
            nextDue: null,
            running: false,
            lastRun: null,
          },
        ],
      });
    }
    if (call.url.startsWith("/api/jobs/runs")) return json({ runs: [] });
    return settingsRead(call);
  });

  render(<SettingsPage />);
  await openRail(/^Downloads & import/);

  const headings = await screen.findAllByText("Scheduled tasks");
  assert.ok(headings.length > 0);
  const job = await screen.findByRole("region", { name: "RSS sync" });
  const toggle = await within(job).findByRole("switch", { name: "RSS sync enabled" });
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  assert.equal(toggle.textContent, "Disabled");
  assert.ok(within(job).getByText("every 15 minutes"));
  assert.equal(
    screen.queryByLabelText("RSS sync interval"),
    null,
    "the interval editor waits until the job is expanded",
  );
  assert.equal(screen.queryByRole("button", { name: "Run now" }), null);
  assert.equal(screen.queryByRole("heading", { name: "Run history" }), null);
  assert.match(screen.getByText(/stopped since/i).textContent ?? "", /stopped since/);

  fireEvent.click(screen.getByRole("button", { name: "Show RSS sync details" }));
  assert.ok(await within(job).findByText("Recent runs"));
  assert.equal(screen.getByLabelText<HTMLInputElement>("RSS sync interval").value, "15");
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("RSS sync interval unit")).value,
    "minutes",
  );
  assert.ok(screen.getByRole("button", { name: "Run now" }));
  assert.equal(
    screen.queryByRole("group", { name: "RSS sync interval quick choices" }),
    null,
    "quick choices wait until the interval is being edited",
  );
  assert.equal(
    screen.queryByText(/Allowed: 1 minute/),
    null,
    "the bounds hint waits until the interval is being edited",
  );

  const interval = screen.getByLabelText<HTMLInputElement>("RSS sync interval");
  act(() => interval.focus());
  assert.ok(await screen.findByRole("group", { name: "RSS sync interval quick choices" }));
  assert.ok(screen.getByText(/Allowed: 1 minute/));
  act(() => interval.blur());
  await waitFor(() =>
    assert.equal(
      screen.queryByRole("group", { name: "RSS sync interval quick choices" }),
      null,
    ),
  );
  assert.equal(screen.queryByText(/Allowed: 1 minute/), null);

  fireEvent.click(screen.getByRole("switch", { name: "RSS sync enabled" }));
  assert.equal(
    screen.getByRole("switch", { name: "RSS sync enabled" }).getAttribute("aria-checked"),
    "true",
  );
  assert.ok(screen.getByText("unsaved"));
  assert.equal(screen.getByRole("button", { name: "Save (1)" }).textContent, "Save (1)");
  assert.ok(stub.calls.every((call) => call.method !== "PATCH"), "the switch is a draft until Save");
  assertNoForbiddenText();
});

const RECOVERY_RETENTION = setting({
  key: "recovery.retention_days",
  value: 30,
  default: 30,
  kind: "integer",
  min: 0,
  max: 3650,
  unit: "days",
  group: "recovery",
  hidden: true,
});

const MUSIC_WRITE_TAGS = setting({
  key: "music.write_tags",
  value: false,
  default: false,
  kind: "boolean",
  group: "music",
});

function recoveryFixture() {
  return {
    items: [
      {
        id: "tag-repair:1",
        kind: "tag-repair",
        targetPath: "/library/music/Artist/Album/01.flac",
        backupPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
        sizeBytes: 3,
        createdAt: "2026-12-01T10:00:00.000Z",
        expiresAt: "2026-12-31T10:00:00.000Z",
        expired: true,
        restorable: true,
        reason: null,
        changes: [{ field: "TITLE", before: "Old", after: "New" }],
      },
    ],
    total: 1,
    limit: 100,
    offset: 0,
    retentionDays: 30,
    generatedAt: "2026-12-14T10:00:00.000Z",
    actions: [
      {
        id: 1,
        at: "2026-12-14T09:00:00.000Z",
        actor: "ui:test",
        action: "restore",
        kind: "tag-repair",
        itemId: "tag-repair:1",
        fromPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
        toPath: "/library/music/Artist/Album/01.flac",
        outcome: "restored",
        detail: null,
      },
    ],
  };
}

test("Recovery is a settings rail pane with retention, restore/prune previews and an action log", async () => {
  let patched: unknown = null;
  const restoreBodies: unknown[] = [];
  const pruneBodies: unknown[] = [];
  const recovery = recoveryFixture();

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([RECOVERY_RETENTION, DELETE_FILES]));
      }
      if (call.method === "GET" && call.url === "/api/recovery") {
        return json(recovery);
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        patched = call.body;
        return json({
          changed: ["recovery.retention_days"],
          settings: [{ ...RECOVERY_RETENTION, value: 14, isOverride: true }, DELETE_FILES],
        });
      }
      if (call.method === "POST" && call.url === "/api/recovery/restore") {
        const body = call.body as { id: string; dryRun: boolean };
        restoreBodies.push(body);
        return json({
          id: body.id,
          kind: "tag-repair",
          dryRun: body.dryRun,
          fromPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
          toPath: "/library/music/Artist/Album/01.flac",
          sizeBytes: 3,
          replacesExisting: true,
          displacedTo: "/library/music/.held/Artist/Album/01.flac/1700000000001-3",
          outcome: body.dryRun ? "planned" : "restored",
          reason: null,
        });
      }
      if (call.method === "POST" && call.url === "/api/recovery/prune") {
        const body = call.body as { dryRun: boolean };
        pruneBodies.push(body);
        return json({
          dryRun: body.dryRun,
          retentionDays: 30,
          now: "2026-12-14T10:00:00.000Z",
          removed: [
            {
              id: "tag-repair:1",
              kind: "tag-repair",
              targetPath: "/library/music/Artist/Album/01.flac",
              backupPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
              sizeBytes: 3,
              createdAt: "2026-12-01T10:00:00.000Z",
              expiresAt: "2026-12-31T10:00:00.000Z",
              reason: "expired",
              detail: null,
            },
          ],
          kept: [],
          refused: [],
          bytesFreed: 3,
        });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  fireEvent.click(category("Recovery"));
  await screen.findByRole("heading", { name: "Recovery" });

  const retention = (await screen.findByLabelText<HTMLInputElement>("Recovery retention"));
  assert.equal(retention.value, "30");
  fireEvent.change(retention, { target: { value: "14" } });
  fireEvent.click(screen.getByRole("button", { name: "Save retention" }));
  await screen.findByText(/Saved recovery retention: 2 weeks \(14 days\)/);
  assert.deepEqual(patched, {
    updates: [
      { key: "recovery.retention_days", value: 14, note: "edited on Settings → Recovery" },
    ],
  });

  fireEvent.click(await screen.findByRole("button", { name: "Preview restore" }));
  await screen.findByText(/Preview: .* → .*/);
  assert.deepEqual(restoreBodies[0], { id: "tag-repair:1", dryRun: true });
  fireEvent.click(screen.getByRole("button", { name: "Restore now" }));
  await screen.findByText(/Restored: .* → .*/);
  assert.deepEqual(restoreBodies[1], { id: "tag-repair:1", dryRun: false });

  fireEvent.click(screen.getByRole("button", { name: "Preview prune" }));
  const applyPrune = await screen.findByRole("button", { name: "Prune 1 expired copy" });
  assert.deepEqual(pruneBodies[0], { dryRun: true });
  fireEvent.click(applyPrune);
  await screen.findByText(/Removed 1 expired copy/);
  assert.deepEqual(pruneBodies[1], { dryRun: false });

  assert.ok(screen.getByText("Recovery action log"));
  assert.ok(screen.getByText(/tag-repair: tag-repair:1/));
  assertNoForbiddenText();
});

const EVENT_RETENTION = setting({
  key: "events.retention_days",
  value: 120,
  default: 120,
  kind: "integer",
  min: 0,
  max: 3650,
  unit: "days",
  group: "events",
  hidden: true,
});

function eventCleanupFixture() {
  return {
    total: 1000,
    oldestAt: "2026-01-01T00:00:00.000Z",
    newestAt: "2026-12-16T10:00:00.000Z",
    retentionDays: 120,
    cutoff: "2026-08-18T12:00:00.000Z",
    expired: 300,
    expiredByClass: [
      { eventClass: "jobs", count: 200 },
      { eventClass: "decisions", count: 100 },
    ],
    byClass: [
      { eventClass: "decisions", count: 400 },
      { eventClass: "jobs", count: 500 },
      { eventClass: "wanted", count: 100 },
    ],
  };
}

test("Event log is a settings rail pane with retention, stats and a previewed cleanup dialog", async () => {
  let patched: unknown = null;
  const pruneBodies: unknown[] = [];

  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([EVENT_RETENTION, DELETE_FILES]));
      }
      if (call.method === "GET" && call.url === "/api/events/cleanup") {
        return json(eventCleanupFixture());
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        patched = call.body;
        return json({
          changed: ["events.retention_days"],
          settings: [{ ...EVENT_RETENTION, value: 60, isOverride: true }, DELETE_FILES],
        });
      }
      if (call.method === "POST" && call.url === "/api/events/prune") {
        const body = call.body as { dryRun?: boolean; scope?: string; eventClass?: string };
        pruneBodies.push(call.body);
        const dryRun = body.dryRun !== false;
        return json({
          dryRun,
          scope: body.scope ?? "retention",
          retentionDays: 120,
          cutoff: "2026-08-18T12:00:00.000Z",
          eventClass: body.eventClass ?? null,
          matched: 300,
          deleted: dryRun ? 0 : 300,
          remaining: 700,
          oldestAt: "2026-01-01T00:00:00.000Z",
          newestAt: "2026-08-01T00:00:00.000Z",
          byClass: [{ eventClass: "jobs", count: 300 }],
          prunedAt: "2026-12-16T12:00:00.000Z",
          markerEventId: dryRun ? null : 900,
        });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  fireEvent.click(category("Event log"));
  await screen.findByRole("heading", { name: "Event log" });

  const retention = (await screen.findByLabelText<HTMLInputElement>("Event retention"));
  assert.equal(retention.value, "120");
  fireEvent.change(retention, { target: { value: "60" } });
  fireEvent.click(screen.getByRole("button", { name: "Save retention" }));
  await screen.findByText(/Saved event retention: 60 days/);
  assert.deepEqual(patched, {
    updates: [
      { key: "events.retention_days", value: 60, note: "edited on Settings → Event log" },
    ],
  });

  await screen.findByText(/1000 events · 300 older than 120 days/);
  assert.ok(screen.getByText("Older than retention"));

  fireEvent.click(screen.getByRole("button", { name: "Clean up events…" }));
  await screen.findByRole("heading", { name: "Clean up events" });
  fireEvent.click(screen.getByRole("button", { name: "Preview cleanup" }));
  await screen.findByText(/Would delete 300 events/);
  assert.deepEqual(pruneBodies[0], { scope: "retention", dryRun: true });

  fireEvent.change(screen.getByLabelText("Event class"), { target: { value: "jobs" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview cleanup" }));
  await waitFor(() => assert.deepEqual(pruneBodies[1], {
    scope: "retention",
    eventClass: "jobs",
    dryRun: true,
  }));
  const deleteJobEvents = await screen.findByRole("button", { name: "Delete 300 events" });
  await waitFor(() => assert.equal((deleteJobEvents as HTMLButtonElement).disabled, false));
  fireEvent.click(deleteJobEvents);
  await waitFor(() => assert.equal(pruneBodies.length, 3));
  assert.deepEqual(pruneBodies[2], { scope: "retention", eventClass: "jobs", dryRun: false });
  await screen.findByText(/Deleted 300 events; 700 remain \(one events\.pruned record kept\)\./);

  const reopen = screen.getByRole("button", { name: "Clean up events…" });
  await waitFor(() => assert.equal((reopen as HTMLButtonElement).disabled, false));
  fireEvent.click(reopen);
  await screen.findByRole("heading", { name: "Clean up events" });
  fireEvent.click(screen.getByRole("radio", { name: /Older than a cut-off date/ }));
  fireEvent.change(screen.getByLabelText(/Cut-off date \(UTC\)/), {
    target: { value: "2026-12-01" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview cleanup" }));
  await waitFor(() =>
    assert.deepEqual(pruneBodies[3], {
      scope: "before",
      before: "2026-12-01T00:00:00.000Z",
      dryRun: true,
    }),
  );

  fireEvent.click(screen.getByRole("radio", { name: /Everything in scope/ }));
  fireEvent.click(screen.getByRole("button", { name: "Preview cleanup" }));
  await waitFor(() => assert.deepEqual(pruneBodies[4], { scope: "all", dryRun: true }));
  const deleteAll = await screen.findByRole("button", { name: "Delete 300 events" });
  assert.equal((deleteAll as HTMLButtonElement).disabled, true);
  fireEvent.change(screen.getByLabelText(/Type DELETE ALL EVENTS to confirm/), {
    target: { value: "DELETE ALL EVENTS" },
  });
  assert.equal((deleteAll as HTMLButtonElement).disabled, false);
  fireEvent.click(deleteAll);
  await screen.findByText(/Deleted 300 events; 700 remain/);
  assert.deepEqual(pruneBodies[5], {
    scope: "all",
    dryRun: false,
    confirm: "DELETE ALL EVENTS",
  });
  assertNoForbiddenText();
});

test("settings that create backups link to the Recovery pane", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([MUSIC_WRITE_TAGS, DELETE_FILES]));
      }
      if (call.method === "GET" && call.url === "/api/recovery") {
        return json({ ...recoveryFixture(), items: [], total: 0, actions: [] });
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await openDownloadsPolicy();
  await screen.findByText("downloads.delete_files_after_import");
  fireEvent.click(category("Music"));
  await screen.findByText("music.write_tags");
  const row = document.querySelector('[data-setting="music.write_tags"]') as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Recovery" }));
  await screen.findByRole("heading", { name: "Recovery" });
  await screen.findByText("No kept copies yet");
});

test("wanted caps render in a Wanted limits group on the music tab", async () => {
  const maxPerDay = setting({
    key: "media.music.wanted.max_per_day",
    value: 25,
    default: 25,
    kind: "integer",
    min: 0,
    max: 1_000,
    unit: "count",
    group: "wanted",
    scope: "music",
    help: "Music wanted items admitted per rolling 24-hour window; 0 disables the daily cap.",
  });
  const maxTotal = setting({
    key: "media.music.wanted.max_total",
    value: 200,
    default: 200,
    kind: "integer",
    min: 0,
    max: 10_000,
    unit: "count",
    group: "wanted",
    scope: "music",
    help: "Active music wanted items allowed at once; 0 disables the total cap.",
  });
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([maxPerDay, maxTotal]));
      }
      return null;
    }),
  );

  render(<SettingsPage />);
  await screen.findByRole("button", { name: "Music" });
  fireEvent.click(screen.getByRole("button", { name: "Music" }));
  fireEvent.click(category("Wanted limits"));
  const day = (await screen.findByLabelText<HTMLInputElement>("Wanted items per day"));
  assert.equal(day.value, "25");
  const total = screen.getByLabelText<HTMLInputElement>("Wanted items in total");
  assert.equal(total.value, "200");
  assert.ok(screen.getByText(/0–1000 count/));
});

test("a media library root is the folder browser with mounted-share suggestions, not a free-text box", async () => {
  const musicRoot = setting({
    key: "media.music.library_root",
    value: "",
    default: "",
    kind: "path",
    group: "media",
    scope: "music",
    allowEmpty: true,
    help:
      "Where music files are placed. Choose a folder on a mounted volume; blank uses import.library_root.",
  });
  let saved = "";
  let sent: unknown = null;
  stub = installFetch(handlerFor((call) => {
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([{ ...musicRoot, value: saved, isOverride: saved !== "" }]));
    }
    if (call.method === "GET" && call.url === "/api/setup/roots") {
      return json({ roots: [{ path: "/music", mount: true, ephemeral: false, writable: true }] });
    }
    if (call.method === "GET" && call.url === "/api/setup/folders") {
      return json({
        listing: {
          path: "/",
          parent: null,
          origins: true,
          entries: [{
            path: "/music",
            name: "music",
            mount: true,
            ephemeral: false,
            writable: true,
            source: "//nas-lab/musik",
            share: { protocol: "smb", host: "nas-lab", name: "musik" },
          }],
          total: 1,
          truncated: false,
          unreadable: null,
        },
      });
    }
    if (call.method === "GET" && call.url === "/api/setup/storage/suggestions") {
      return json({
        suggestions: [{
          purpose: "music",
          path: "/music",
          source: "//nas-lab/musik",
          share: { protocol: "smb", host: "nas-lab", name: "musik" },
          mountTarget: "/music",
          writable: true,
          readOnly: false,
          matchedBy: "share-name",
          reason: "musik on nas-lab is mounted at /music and looks like your Music folder.",
        }],
      });
    }
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      saved = "/music";
      return json({ changed: ["media.music.library_root"], settings: [] });
    }
    return null;
  }));

  render(<SettingsPage />);
  await screen.findByRole("button", { name: "Music" });
  fireEvent.click(screen.getByRole("button", { name: "Music" }));

  const row = await waitFor(() => {
    const found = document.querySelector('[data-setting="media.music.library_root"]');
    assert.ok(found instanceof HTMLElement);
    return found;
  });
  const region = within(row);
  assert.ok(region.getByText(/Where music files are placed/));
  assert.equal(
    region.getByRole("status", { name: "Folder selection" }).textContent,
    "No folder chosen.",
  );
  assert.equal(
    region.queryByRole("region", { name: "Folder contents" }),
    null,
    "the browser stays collapsed until the path is edited",
  );
  assert.equal(
    stub.calls.some((call) =>
      call.url.startsWith("/api/setup/folders") || call.url.startsWith("/api/setup/storage/suggestions")),
    false,
    "a collapsed path setting loads neither the browser listing nor the share suggestions",
  );
  assert.equal(
    region.queryByRole("textbox", { name: "Library root" }),
    null,
    "no free-text input carries the folder",
  );

  fireEvent.click(region.getByRole("button", { name: "Choose folder" }));
  assert.equal(
    region.getByRole("button", { name: "Close folder browser" }).getAttribute("aria-expanded"),
    "true",
  );
  await region.findByRole("region", { name: "Folder contents" });
  assert.equal(
    region.queryByRole("textbox", { name: "Library root" }),
    null,
    "no free-text input carries the folder",
  );

  fireEvent.click(await region.findByRole("button", { name: "Use for Music" }));
  assert.match(row.textContent ?? "", /Selected folder \(not saved\): \/music/);
  assert.equal(
    region.queryByRole("region", { name: "Folder contents" }),
    null,
    "choosing a share closes the browser back to the summary",
  );
  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "media.music.library_root", value: "/music" }]),
  );
  assertNoForbiddenText();
});

test("the import roots use the folder browser and filter suggestions by purpose", async () => {
  const downloadRoot = setting({
    key: "import.download_root",
    value: "",
    default: "",
    kind: "path",
    group: "import",
    allowEmpty: true,
    help: "Absolute path every source must resolve inside.",
  });
  const libraryRoot = setting({
    key: "import.library_root",
    value: "",
    default: "",
    kind: "path",
    group: "import",
    allowEmpty: true,
    help: "Absolute path every target must resolve inside.",
  });
  const suggestions = [
    {
      purpose: "music",
      path: "/music",
      source: "//nas-lab/musik",
      share: { protocol: "smb", host: "nas-lab", name: "musik" },
      mountTarget: "/music",
      writable: true,
      readOnly: false,
      matchedBy: "share-name",
      reason: "musik on nas-lab is mounted at /music and looks like your Music folder.",
    },
    {
      purpose: "download",
      path: "/downloads",
      source: "//nas-lab/dump",
      share: { protocol: "smb", host: "nas-lab", name: "dump" },
      mountTarget: "/downloads",
      writable: true,
      readOnly: false,
      matchedBy: "share-name",
      reason: "dump on nas-lab is mounted at /downloads and looks like your Downloads folder.",
    },
  ];
  stub = installFetch(handlerFor((call) => {
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([downloadRoot, libraryRoot]));
    }
    if (call.method === "GET" && call.url === "/api/setup/roots") {
      return json({
        roots: [
          { path: "/music", mount: true, ephemeral: false, writable: true },
          { path: "/downloads", mount: true, ephemeral: false, writable: true },
        ],
      });
    }
    if (call.method === "GET" && call.url === "/api/setup/folders") {
      return json({
        listing: {
          path: "/",
          parent: null,
          origins: true,
          entries: [],
          total: 0,
          truncated: false,
          unreadable: null,
        },
      });
    }
    if (call.method === "GET" && call.url === "/api/setup/storage/suggestions") {
      return json({ suggestions });
    }
    return null;
  }));

  render(<SettingsPage />);
  await openRail(/^Downloads & import/);
  const rows = await waitFor(() => {
    const download = document.querySelector('[data-setting="import.download_root"]');
    const library = document.querySelector('[data-setting="import.library_root"]');
    assert.ok(download instanceof HTMLElement);
    assert.ok(library instanceof HTMLElement);
    return { download, library };
  });
  const download = within(rows.download);
  const library = within(rows.library);
  assert.equal(download.queryByRole("region", { name: "Folder contents" }), null);
  assert.equal(library.queryByRole("region", { name: "Folder contents" }), null);

  fireEvent.click(download.getByRole("button", { name: "Choose folder" }));
  await download.findByRole("region", { name: "Folder contents" });
  assert.equal(download.queryByRole("textbox"), null, "the download root is not a free-text input");
  await download.findByRole("button", { name: "Use for Downloads" });
  assert.equal(download.queryByRole("button", { name: "Use for Music" }), null);

  fireEvent.click(library.getByRole("button", { name: "Choose folder" }));
  await library.findByRole("region", { name: "Folder contents" });
  assert.equal((await library.findAllByRole("button", { name: "Use this share" })).length, 2);
  assertNoForbiddenText();
});

test("a saved folder opens its browser at that folder, and choosing another collapses it", async () => {
  const downloadRoot = setting({
    key: "import.download_root",
    value: "/downloads",
    default: "",
    isOverride: true,
    kind: "path",
    group: "import",
    allowEmpty: true,
    help: "Absolute path every source must resolve inside.",
  });
  const folder = (name: string, path: string) => ({
    name,
    path,
    mount: false,
    ephemeral: false,
    writable: true,
  });
  stub = installFetch(handlerFor((call) => {
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([downloadRoot]));
    }
    if (call.method === "GET" && call.url === "/api/setup/roots") {
      return json({ roots: [{ path: "/downloads", mount: true, ephemeral: false, writable: true }] });
    }
    if (call.url === "/api/setup/folders?path=%2Fdownloads") {
      return json({
        listing: {
          path: "/downloads",
          parent: "/",
          origins: false,
          entries: [folder("complete", "/downloads/complete")],
          total: 1,
          truncated: false,
          unreadable: null,
        },
      });
    }
    if (call.url === "/api/setup/folders?path=%2Fdownloads%2Fcomplete") {
      return json({
        listing: {
          path: "/downloads/complete",
          parent: "/downloads",
          origins: false,
          entries: [],
          total: 0,
          truncated: false,
          unreadable: null,
        },
      });
    }
    if (call.method === "GET" && call.url === "/api/setup/storage/suggestions") {
      return json({ suggestions: [] });
    }
    return null;
  }));

  render(<SettingsPage />);
  await openRail(/^Downloads & import/);
  const row = await waitFor(() => {
    const found = document.querySelector('[data-setting="import.download_root"]');
    assert.ok(found instanceof HTMLElement);
    return found;
  });
  const region = within(row);
  assert.equal(
    region.getByRole("status", { name: "Folder selection" }).textContent,
    "Saved folder: /downloads",
  );

  fireEvent.click(region.getByRole("button", { name: "Change folder" }));
  const contents = await within(region.getByRole("region", { name: "Folder contents" }))
    .findByRole("button", { name: "complete" });
  assert.ok(
    stub.calls.some((call) => call.url === "/api/setup/folders?path=%2Fdownloads"),
    "the browser opens at the saved folder",
  );

  fireEvent.click(contents);
  const use = await region.findByRole<HTMLButtonElement>("button", { name: "Use this folder" });
  await waitFor(() => assert.equal(use.disabled, false));
  fireEvent.click(use);

  assert.equal(region.queryByRole("region", { name: "Folder contents" }), null);
  assert.ok(region.getByRole("button", { name: "Change folder" }));
  assert.match(
    region.getByRole("status", { name: "Folder selection" }).textContent ?? "",
    /Selected folder \(not saved\): \/downloads\/complete/,
  );
  assertNoForbiddenText();
});

test("a scope, category and setting hash deep-link opens the right tab, category and control", async () => {
  const movieQuality = setting({
    key: "media.movie.quality.profile",
    value: "bluray-1080p",
    default: "any",
    kind: "enum",
    values: ["any", "bluray-1080p"],
    group: "media",
    scope: "movie",
  });
  stub = installFetch(handlerFor((call) => {
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse([INSTANCE_NAME, movieQuality]));
    }
    return null;
  }));
  window.history.replaceState(
    null,
    "",
    "/settings?scope=movie&category=media#setting-media.movie.quality.profile",
  );
  try {
    render(<SettingsPage />);
    const select = await screen.findByLabelText<HTMLSelectElement>("Profile");
    assert.equal(select.value, "bluray-1080p");
    assert.equal(screen.getByRole("button", { name: "Movies" }).getAttribute("aria-pressed"), "true");
    assert.ok(
      within(screen.getByRole("main")).getByRole("heading", { name: "Library & quality" }),
    );
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "movie");
    assert.equal(params.get("category"), "media");
    assert.equal(window.location.hash, "#setting-media.movie.quality.profile");
    await waitFor(() => assert.equal(document.activeElement, select));
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("Providers is one Settings category whose Indexers tab opens a linked search query", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([
          INSTANCE_NAME,
          setting({
            key: "indexers.retry_count",
            value: 1,
            default: 1,
            kind: "number",
            min: 0,
            max: 5,
            group: "indexers",
          }),
          setting({
            key: "search.concurrency",
            value: 2,
            default: 2,
            kind: "number",
            min: 1,
            max: 16,
            group: "search",
          }),
        ]));
      }
      if (call.url === "/api/providers/implementations") return json({ implementations: [] });
      if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
      return null;
    }),
  );
  window.history.replaceState(
    null,
    "",
    "/settings?scope=shared&category=providers&tab=indexers&q=Artist%20%26%20Co#search",
  );
  try {
    render(<SettingsPage />);
    const box = await screen.findByPlaceholderText<HTMLInputElement>(/an artist, an album, a title/);
    await waitFor(() => assert.equal(box.value, "Artist & Co"));
    assert.ok(document.getElementById("search")?.contains(box));
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "shared");
    assert.equal(params.get("category"), "providers");
    assert.equal(params.get("tab"), "indexers");
    assert.equal(params.get("q"), "Artist & Co");
    const nav = screen.getByRole("navigation", { name: "Settings categories" });
    assert.ok(within(nav).getByRole("button", { name: "Connections" }));
    assert.equal(within(nav).queryByRole("button", { name: "Indexers" }), null);
    assert.equal(within(nav).queryByRole("button", { name: "Search" }), null);
    const tabs = within(screen.getByRole("group", { name: "Provider settings" }));
    assert.ok(tabs.getByRole("button", { name: "Indexers", pressed: true }));
    assert.ok(tabs.getByRole("button", { name: "Metadata", pressed: false }));
    assert.ok(tabs.getByRole("button", { name: "Servers", pressed: false }));
    assert.ok(document.querySelector('[data-setting="indexers.retry_count"]'));
    assert.ok(document.querySelector('[data-setting="search.concurrency"]'));
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("Providers Servers opens from integration links and holds the server policy", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([
          INSTANCE_NAME,
          setting({
            key: "integrations.search_limit",
            value: 10,
            default: 10,
            kind: "number",
            min: 1,
            max: 50,
            group: "integrations",
          }),
          setting({
            key: "discovery.max_hosts",
            value: 512,
            default: 512,
            kind: "number",
            min: 1,
            max: 4096,
            group: "discovery",
          }),
        ]));
      }
      if (call.url === "/api/integrations/implementations") return json({ implementations: [] });
      if (call.url === "/api/integrations") return json({ instances: [], envFallback: false });
      if (call.url === "/api/setup/network" && call.method === "GET") {
        return json({
          target: "192.168.1.0/24",
          source: "opened-on",
          useful: true,
          detail: "You opened this page on 192.168.1.0/24.",
          candidates: [],
          commonTargets: [],
        });
      }
      return null;
    }),
  );
  window.history.replaceState(
    null,
    "",
    "/settings?scope=shared&category=integrations#setting-integrations.search_limit",
  );
  try {
    render(<SettingsPage />);
    assert.ok(await screen.findByRole("heading", { name: "Add media server" }));
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "shared");
    assert.equal(params.get("category"), "providers");
    assert.equal(params.get("tab"), "servers", "the old category is rewritten to its home");
    assert.equal(category("Connections").getAttribute("aria-current"), "true");
    assert.equal(
      within(screen.getByRole("navigation", { name: "Settings categories" }))
        .queryByRole("button", { name: "Integrations" }),
      null,
    );
    const tabs = within(screen.getByRole("group", { name: "Provider settings" }));
    assert.ok(tabs.getByRole("button", { name: "Servers", pressed: true }));
    assert.ok(document.querySelector('[data-setting="integrations.search_limit"]'));
    assert.ok(document.querySelector('[data-setting="discovery.max_hosts"]'));
    assert.ok(screen.getByRole("heading", { name: "Media server policy" }));
    assert.ok(screen.getByRole("heading", { name: "Network discovery" }));
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("old indexers and search setting links open Providers Indexers", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([
          setting({
            key: "search.concurrency",
            value: 2,
            default: 2,
            kind: "number",
            min: 1,
            max: 16,
            group: "search",
          }),
        ]));
      }
      if (call.url === "/api/providers/implementations") return json({ implementations: [] });
      if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
      return null;
    }),
  );
  window.history.replaceState(
    null,
    "",
    "/settings?scope=shared&category=search#setting-search.concurrency",
  );
  try {
    render(<SettingsPage />);
    await screen.findByPlaceholderText(/an artist, an album, a title/);
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "shared");
    assert.equal(params.get("category"), "providers");
    assert.equal(params.get("tab"), "indexers");
    const tabs = within(screen.getByRole("group", { name: "Provider settings" }));
    assert.ok(tabs.getByRole("button", { name: "Indexers", pressed: true }));
    assert.ok(document.querySelector('[data-setting="search.concurrency"]'));
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("Downloads is one Settings category with Clients and Policy tabs, and a setting hash opens Policy", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME, STALL_HOURS]));
      }
      if (call.url === "/api/providers/implementations") return json({ implementations: [] });
      if (call.url === "/api/providers?kind=download-client") {
        return json({ providers: [], count: 0 });
      }
      if (call.url === "/api/integrations") return json({ instances: [] });
      return null;
    }),
  );
  window.history.replaceState(
    null,
    "",
    "/settings?scope=shared&category=downloads&tab=policy#setting-downloads.stall_hours",
  );
  try {
    render(<SettingsPage />);
    assert.ok(await screen.findByLabelText("Stall hours"), "the setting hash opens the Policy tab");
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "shared");
    assert.equal(params.get("category"), "downloads");
    assert.equal(params.get("tab"), "policy");
    const tabs = within(screen.getByRole("group", { name: "Download settings" }));
    assert.ok(tabs.getByRole("button", { name: "Policy", pressed: true }));
    assert.ok(tabs.getByRole("button", { name: "Clients", pressed: false }));

    fireEvent.click(tabs.getByRole("button", { name: "Clients" }));
    assert.equal(
      new URLSearchParams(window.location.search).get("tab"),
      "clients",
      "switching the category tab stays in the URL",
    );
    assert.ok(await screen.findByText("Configured clients"));
    assert.equal(screen.queryByLabelText("Stall hours"), null);
    assert.ok(tabs.getByRole("button", { name: "Clients", pressed: true }));
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("Access is a Settings category with one guard switch and the token controls", async () => {
  const authEnabled = setting({
    key: "auth.enabled",
    value: false,
    default: false,
    kind: "boolean",
    group: "auth",
  });
  const authCoalesce = setting({
    key: "auth.last_used_coalesce_ms",
    value: 60_000,
    default: 60_000,
    kind: "number",
    min: 0,
    max: 3_600_000,
    unit: "milliseconds",
    group: "auth",
  });
  let enabled = false;
  const patches: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json(settingsResponse([INSTANCE_NAME, authEnabled, authCoalesce]));
      }
      if (call.method === "PATCH" && call.url === "/api/settings") {
        patches.push(call.body);
        enabled = true;
        return json({ changed: ["auth.enabled"] });
      }
      if (call.url === "/api/auth/status") {
        return json({
          enabled,
          authenticated: enabled,
          actor: "test operator",
          scope: null,
          scopes: enabled ? ["read", "write"] : [],
          tokens: null,
        });
      }
      if (call.url === "/api/tokens") return json({ tokens: [], scope: "all" });
      if (call.url === "/api/tokens/scopes") {
        return json({ scopes: ["read", "write"], definitions: [] });
      }
      return null;
    }),
  );
  const confirm = window.confirm.bind(window);
  window.confirm = () => true;
  try {
    render(<SettingsPage />);
    await openRail("Server");
    await screen.findByLabelText("Instance name");

    assert.ok(await screen.findByRole("heading", { name: "Access guard" }));
    assert.ok(screen.getByRole("heading", { name: "Create a token" }));
    assert.ok(await screen.findByText("auth.last_used_coalesce_ms"));
    assert.equal(
      document.querySelector('[data-setting="auth.enabled"]'),
      null,
      "the guard switch is not repeated as a generic row",
    );

    fireEvent.click(screen.getByRole("button", { name: "Require a token" }));
    assert.ok(await screen.findByRole("button", { name: "Stop requiring a token" }));
    assert.equal(patches.length, 1);
    assertNoForbiddenText();
  } finally {
    window.confirm = confirm;
  }
});

test("a tokens-only token can still open Access when Settings cannot be read", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.method === "GET" && call.url === "/api/settings") {
        return json({ error: { message: "settings need read or settings scope" } }, 403);
      }
      if (call.url === "/api/auth/status") {
        return json({
          enabled: true,
          authenticated: true,
          actor: "token:fixture",
          scope: "tokens",
          scopes: ["tokens"],
          tokens: null,
        });
      }
      if (call.url === "/api/tokens") return json({ tokens: [], scope: "all" });
      if (call.url === "/api/tokens/scopes") {
        return json({ scopes: ["read", "write", "tokens"], definitions: [] });
      }
      return null;
    }),
  );
  window.history.replaceState(null, "", "/settings?scope=shared&category=auth");
  try {
    render(<SettingsPage />);
    assert.ok(await screen.findByRole("heading", { name: "Access guard" }));
    assert.ok(screen.getByRole("heading", { name: "Create a token" }));
    assert.ok(screen.getByText(/only Access is shown/));
    assert.ok(await screen.findByText(/cannot change settings, so the switch is not offered/));
    assert.equal(screen.queryByRole("button", { name: "Stop requiring a token" }), null);
    assert.equal(
      screen.queryByText("settings need read or settings scope"),
      null,
      "the raw settings refusal is replaced by an explanation",
    );
    const params = new URLSearchParams(window.location.search);
    assert.equal(params.get("scope"), "shared");
    assert.equal(params.get("category"), "server");
    assertNoForbiddenText();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
