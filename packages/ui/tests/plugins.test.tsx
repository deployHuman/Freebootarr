import "./dom";

import React from "react";

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import PluginsPage from "../app/plugins/page";
import { installFetch, json, overviewFixture, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

test("installed plugins lead, with upload visible and reference behind a disclosure", async () => {
  stub = installFetch((call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/plugins") return json({ dir: "/state/plugins", host: "test", plugins: [] });
    if (call.url === "/api/plugins/host") return json({ plugins: [] });
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  });

  render(<PluginsPage />);
  await screen.findByText("No plugin folders found");

  const page = within(screen.getByRole("main"));
  const [firstCard] = page.getAllByRole("heading", { level: 2 });
  assert.equal(firstCard?.textContent, "Installed plugins");
  const upload = page.getByLabelText("Plugin folder");
  assert.equal(upload.closest("section")?.id, "plugin-upload");
  assert.equal(page.getByRole("link", { name: "Upload plugin" }).getAttribute("href"), "#plugin-upload");
  assert.ok(page.getByText(/install only what you trust/i, { selector: "div.small.muted" }));

  const summary = page.getByText("Format, kinds and manifest example");
  const reference = summary.closest("details");
  assert.ok(reference && !reference.open);
  fireEvent.click(summary);
  assert.ok(reference.open);
  assert.equal(page.getByRole("region", { name: "Plugin kinds" }).tabIndex, 0);
});
