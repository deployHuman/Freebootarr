/**
 * The MusicBrainz-sharing report on the Integrations page.
 *
 * It is advice beside the connection it is about: a sentence on the row, asked
 * for on demand (two admin reads are not a page-load cost). `unknown` is said as
 * "could not tell", never as "fine", because a server that will not answer is a
 * gap in what we know.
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

const FIELD = {
  field: "baseUrl",
  label: "Base URL",
  kind: "url",
  required: true,
  help: "Absolute http or https URL.",
};

const IMPLEMENTATIONS = {
  implementations: [
    {
      id: "jellyfin",
      label: "Jellyfin",
      available: true,
      unavailableReason: null,
      secretLabel: "api-key",
      settings: [FIELD],
      secrets: [{ field: "apiKey", label: "API key", required: true, help: "From the dashboard." }],
      defaults: { baseUrl: "http://127.0.0.1:8096" },
      capabilities: { search: true, item: true, recentlyAdded: true, refresh: true, libraries: true },
    },
  ],
};

const INSTANCE = {
  id: "jf-1",
  kind: "jellyfin",
  name: "Home Jellyfin",
  baseUrl: "http://jellyfin.lan:8096",
  hasApiKey: true,
  secretLabel: "api-key",
  enabled: true,
  available: true,
  source: "stored",
  createdBy: "ui:local",
  createdAt: "2026-12-11T10:00:00.000Z",
};

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function renderServers(): void {
  render(
    <ProvidersPanel
      activeTab="servers"
      onTabChange={() => {}}
      rows={[]}
      renderSetting={() => null}
    />,
  );
}

function handler(tenant: unknown) {
  return (call: FetchCall): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/integrations/implementations") return json(IMPLEMENTATIONS);
    if (call.url === "/api/integrations") {
      return json({ instances: [INSTANCE], envFallback: false });
    }
    if (call.url === "/api/integrations/jf-1/musicbrainz-tenant") return json({ tenant });
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

async function ask(tenant: unknown): Promise<string> {
  stub = installFetch(handler(tenant));
  renderServers();
  // The name appears in the row and in the search picker, so this is findAll.
  await screen.findAllByText(INSTANCE.name);
  fireEvent.click(screen.getByRole("button", { name: `More actions for ${INSTANCE.name}` }));
  fireEvent.click(screen.getByRole("button", { name: "Check MusicBrainz" }));
  await waitFor(() =>
    assert.match(document.body.textContent ?? "", /queries MusicBrainz|does not query MusicBrainz/),
  );
  return document.body.textContent ?? "";
}

test("a tenant is reported where the connection lives, with the shared limit", async () => {
  const text = await ask({
    verdict: "uses",
    plugins: ["MusicBrainz"],
    libraries: ["Music"],
  });

  assert.match(text, /This server also queries MusicBrainz/);
  assert.match(text, /plugin MusicBrainz/);
  assert.match(text, /library Music/);
  assert.match(text, /1 request\/second limit/);
  assert.match(text, /turning its MusicBrainz provider off is the fix/i);
  assertNoForbiddenText();
});

test("a server that does not use it says so, without advice", async () => {
  const text = await ask({ verdict: "does-not-use", plugins: [], libraries: [] });

  assert.match(text, /This server does not query MusicBrainz\./);
  assert.doesNotMatch(text, /1 request\/second limit/);
});

test("an unreadable answer is could-not-tell, never fine", async () => {
  const text = await ask({
    verdict: "unknown",
    plugins: [],
    libraries: [],
    reason: "needs an admin key",
  });

  assert.match(text, /Could not tell whether this server queries MusicBrainz/);
  assert.match(text, /needs an admin key/);
  assert.doesNotMatch(text, /does not query MusicBrainz/);
});
