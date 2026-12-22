import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SettingsPage from "../app/settings/page";
import { SettingControl } from "../components/controls/SettingControl";
import { browserLocaleSuggestion, LOCALE_OPTIONS_ROUTE } from "../lib/locale";
import type { SettingsDescription } from "../lib/types";
import { installFetch, json, overviewFixture, setupFixture, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const OPTIONS = {
  regions: [
    { code: "SE", name: "Sweden" },
    { code: "US", name: "United States" },
  ],
  languages: [
    { code: "sv-SE", name: "Swedish (Sweden)" },
    { code: "en-US", name: "English (United States)" },
  ],
  source: "builtin",
};

function stubOptions(): void {
  stub = installFetch((call) => {
    if (call.method === "GET" && call.url === LOCALE_OPTIONS_ROUTE) return json(OPTIONS);
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });
}

test("a region is a closed picker with TMDB default and a browser suggestion", async () => {
  stubOptions();
  let value = "";
  render(
    <SettingControl
      setting={{ key: "discover.region", label: "Release region", kind: "region", allowEmpty: true }}
      value={value}
      onChange={(next) => {
        value = String(next);
      }}
    />,
  );

  const picker = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Release region" });
  await waitFor(() =>
    assert.ok([...picker.options].some((option) => option.value === "SE"), "regions arrived"),
  );
  assert.equal(picker.options[0]?.value, "");
  assert.match(picker.options[0]?.textContent ?? "", /TMDB default/);
  assert.ok(
    [...picker.options].some(
      (option) => option.value === "SE" && option.textContent === "Sweden (SE)",
    ),
  );
  assert.ok(
    [...picker.options].some((option) => option.textContent?.includes("(your browser)")),
    "the detected browser region is pinned",
  );
  assert.equal(document.querySelector('input[type="text"]'), null, "no free-text box");
  fireEvent.change(picker, { target: { value: "SE" } });
  assert.equal(value, "SE");
});

test("a language is a closed picker that keeps a stored value outside the list", async () => {
  stubOptions();
  render(
    <SettingControl
      setting={{ key: "discover.language", label: "TMDB language", kind: "language" }}
      value="sv"
      onChange={() => undefined}
    />,
  );

  const picker = await screen.findByRole<HTMLSelectElement>("combobox", { name: "TMDB language" });
  await waitFor(() =>
    assert.ok([...picker.options].some((option) => option.value === "sv-SE"), "languages arrived"),
  );
  assert.ok(
    [...picker.options].some(
      (option) => option.value === "sv-SE" && option.textContent === "Swedish (Sweden) — sv-SE",
    ),
  );
  assert.equal(picker.value, "sv", "an unlisted stored value stays selected");
  assert.ok(
    [...picker.options].some(
      (option) => option.value === "sv" && option.textContent === "Swedish — sv",
    ),
  );
  assert.equal(document.querySelector('input[type="text"]'), null, "no free-text box");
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

test("the settings page names each discover category for what it controls", async () => {
  const rows: SettingsDescription[] = [
    setting({
      key: "discover.language",
      value: "en-US",
      default: "en-US",
      kind: "language",
      group: "tmdb",
    }),
    setting({
      key: "discover.tmdb_request_interval_ms",
      value: 100,
      default: 100,
      kind: "integer",
      group: "tmdb",
      unit: "milliseconds",
    }),
    setting({
      key: "discover.region",
      value: "",
      default: "",
      kind: "region",
      group: "discover",
      allowEmpty: true,
    }),
    setting({
      key: "discover.shelf_size",
      value: 20,
      default: 20,
      kind: "integer",
      group: "discover",
      unit: "count",
    }),
    setting({
      key: "discover.snapshot_ttl_ms",
      value: 600000,
      default: 600000,
      kind: "integer",
      group: "discover",
      unit: "milliseconds",
    }),
    setting({
      key: "discover.new_series_days",
      value: 90,
      default: 90,
      kind: "integer",
      group: "discover",
      unit: "days",
    }),
    setting({
      key: "discover.tv_want",
      value: "latest",
      default: "latest",
      kind: "enum",
      values: ["latest", "all"],
      group: "tv_want",
      scope: "tv",
    }),
    setting({
      key: "discovery.max_hosts",
      value: 254,
      default: 254,
      kind: "integer",
      group: "discovery",
      unit: "count",
    }),
  ];
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const defaults = Object.fromEntries(rows.map((row) => [row.key, row.default]));
  stub = installFetch((call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/setup") return json(setupFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/settings/history?limit=15") return json({ changes: [] });
    if (call.method === "GET" && call.url === "/api/settings") {
      return json({
        settings: rows,
        values,
        defaults,
        leafKeys: rows.map((row) => row.key),
        actor: "test",
      });
    }
    if (call.method === "GET" && call.url === LOCALE_OPTIONS_ROUTE) return json(OPTIONS);
    if (call.url === "/api/providers/implementations") return json({ implementations: [] });
    if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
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
    if (call.url === "/api/diagnostics") {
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
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  render(<SettingsPage />);

  const categories = await screen.findByRole("navigation", { name: "Settings categories" });
  assert.ok(within(categories).getByRole("button", { name: "Connections" }));
  assert.ok(within(categories).getByRole("button", { name: "Media" }));
  assert.equal(within(categories).queryByRole("button", { name: "Discover shelves" }), null);
  assert.equal(within(categories).queryByRole("button", { name: "TMDB" }), null);
  assert.equal(within(categories).queryByRole("button", { name: "Network discovery" }), null);
  assert.equal(within(categories).queryByRole("button", { name: "Discover" }), null);

  fireEvent.click(within(categories).getByRole("button", { name: "Connections" }));
  const providerTabs = within(screen.getByRole("group", { name: "Provider settings" }));
  fireEvent.click(providerTabs.getByRole("button", { name: "Metadata" }));
  const language = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "Language on media titles",
  });
  assert.equal(language.value, "en-US");
  assert.equal(screen.queryByRole("textbox", { name: "Language on media titles" }), null);
  assert.ok(screen.getByRole("heading", { name: "TMDB" }));

  fireEvent.click(within(categories).getByRole("button", { name: "Media" }));
  const region = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Release region" });
  assert.ok(screen.getByRole("heading", { name: "Discover shelves" }));
  await waitFor(() =>
    assert.ok([...region.options].some((option) => option.value === "SE")),
  );
  assert.match(region.options[0]?.textContent ?? "", /TMDB default/);
  assert.equal(screen.queryByRole("textbox", { name: "Release region" }), null);
  assert.match(document.body.textContent ?? "", /shelf size also caps music recommendations/i);

  fireEvent.click(screen.getByRole("button", { name: "TV" }));
  const tvWant = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "TV Want default",
  });
  assert.deepEqual(
    [...tvWant.options].map((option) => option.value),
    ["latest", "all"],
  );
  assert.ok(screen.getByRole("heading", { name: "TV Want" }));

  fireEvent.click(screen.getByRole("button", { name: "Shared" }));
  fireEvent.click(within(categories).getByRole("button", { name: "Connections" }));
  fireEvent.click(
    within(screen.getByRole("group", { name: "Provider settings" }))
      .getByRole("button", { name: "Servers" }),
  );
  assert.ok(await screen.findByRole("heading", { name: "Network discovery" }));
});

test("the browser locale suggestion supplies a likely region and canonical tag", () => {
  const navigatorWithLocales = navigator as Navigator & { languages: readonly string[] };
  const previousLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");
  const previousLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
  Object.defineProperty(navigator, "languages", { value: ["sv"], configurable: true });
  Object.defineProperty(navigator, "language", { value: "sv", configurable: true });
  try {
    assert.deepEqual(browserLocaleSuggestion(), { region: "SE", language: "sv-SE" });
  } finally {
    if (previousLanguages === undefined) delete (navigatorWithLocales as unknown as Record<string, unknown>).languages;
    else Object.defineProperty(navigator, "languages", previousLanguages);
    if (previousLanguage === undefined) delete (navigator as unknown as Record<string, unknown>).language;
    else Object.defineProperty(navigator, "language", previousLanguage);
  }
});
