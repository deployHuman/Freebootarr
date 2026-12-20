import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Providers } from "../components/Providers";
import type { ProviderImplementation, ProviderView } from "../lib/types";
import { assertNoForbiddenText, installFetch, json, type FetchStub } from "./support";

const IMPLEMENTATION: ProviderImplementation = {
  id: "qbittorrent",
  kind: "download-client",
  label: "qBittorrent",
  available: true,
  unavailableReason: null,
  settings: [
    { field: "baseUrl", kind: "url", required: true, help: "The host" },
    { field: "port", kind: "integer", required: false, min: 1, max: 65535, help: "The port" },
    { field: "category", kind: "text", required: false, help: "Default category" },
    { field: "pathMappings", kind: "text-list", required: false, help: "Client paths" },
  ],
  secrets: [{ field: "password", required: false, help: "Password" }],
};

const PROVIDER: ProviderView = {
  id: "qbit-main",
  kind: "download-client",
  implementation: IMPLEMENTATION.id,
  name: "Primary downloader",
  enabled: false,
  archived: false,
  settings: {
    baseUrl: "http://client.example.test",
    port: 8080,
    category: "old-category",
    pathMappings: ["/remote/Albums, EPs=/media/Albums, EPs", "/remote/Films=/media/Films"],
  },
  available: true,
  unavailableReason: null,
  secrets: { password: "••••f9bc" },
  hasSecrets: true,
  createdAt: "2026-12-05T12:00:00Z",
  updatedAt: "2026-12-05T12:00:00Z",
  archivedAt: null,
};

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function fixture(): unknown[] {
  let row = PROVIDER;
  const writes: unknown[] = [];
  stub = installFetch((call) => {
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [IMPLEMENTATION] });
    }
    if (call.url === "/api/providers?kind=download-client") {
      return json({ providers: [row], count: 1 });
    }
    if (call.url === "/api/providers/qbit-main" && call.method === "PATCH") {
      writes.push(call.body);
      const update = call.body as { name?: string; settings?: Record<string, unknown> };
      row = { ...row, name: update.name ?? row.name, settings: update.settings ?? row.settings };
      return json({ provider: row });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });
  return writes;
}

test("Edit sends one PATCH, preserving unedited choices, paths, and credentials", async () => {
  const writes = fixture();
  render(<Providers kind="download-client" />);
  await screen.findByText(PROVIDER.name);
  fireEvent.click(screen.getByRole("button", { name: "Add client" }));
  await screen.findByRole("option", { name: "qBittorrent" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  assert.ok(screen.getByRole("heading", { name: "Edit Primary downloader" }));

  assert.equal(
    screen.getByLabelText<HTMLInputElement>("qBittorrent address").value,
    "client.example.test",
    "the stored URL is split into its host",
  );
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("qBittorrent address scheme")).value,
    "http",
    "and its scheme",
  );
  assert.equal(screen.getByLabelText<HTMLInputElement>("Port").value, "8080");
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  assert.equal(password.value, "");
  assert.ok(!document.body.innerHTML.includes(PROVIDER.secrets.password ?? ""));
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled, true);

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed downloader" } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "new-category" } });
  fireEvent.change(password, { target: { value: " " } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Renamed downloader");

  assert.deepEqual(writes, [{
    name: "Renamed downloader",
    settings: { ...PROVIDER.settings, category: "new-category" },
  }]);
  assert.ok(screen.getByRole("button", { name: "Enable" }), "save does not enable a disabled client");
});

test("Cancel discards only the edit and shown secrets are never the saved masks", async () => {
  const writes = fixture();
  render(<Providers kind="download-client" />);
  await screen.findByText(PROVIDER.name);
  fireEvent.click(screen.getByRole("button", { name: "Add client" }));
  await screen.findByRole("option", { name: "qBittorrent" });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Unsaved new client" } });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));

  const replacement = "replacement-fixture-password";
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: replacement } });
  assert.ok(!document.body.innerHTML.includes(replacement));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  assert.equal(screen.getByLabelText<HTMLInputElement>("Name").value, "Unsaved new client");
  assert.deepEqual(writes, []);

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  assert.equal(password.value, "", "cancelled input is forgotten");
  fireEvent.change(password, { target: { value: replacement } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByRole("heading", { name: "Add a download client" });
  assert.deepEqual(writes, [{ secrets: { password: replacement } }]);
});

const REQUIRED_SECRET: ProviderImplementation = {
  ...IMPLEMENTATION,
  id: "sabnzbd",
  label: "SABnzbd",
  secrets: [{ field: "apiKey", required: true, help: "The API key" }],
};

const STORED_CREDENTIAL: ProviderView = {
  ...PROVIDER,
  id: "newsreader",
  implementation: REQUIRED_SECRET.id,
  name: "Stored newsreader",
  settings: { baseUrl: "http://newsreader.example.test", port: 8080 },
  secrets: { apiKey: "••••1234" },
};

test("a stored required secret is not demanded again when only the name changes", async () => {
  const writes: unknown[] = [];
  let row = STORED_CREDENTIAL;
  stub = installFetch((call) => {
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [REQUIRED_SECRET] });
    }
    if (call.url === "/api/providers?kind=download-client") return json({ providers: [row], count: 1 });
    if (call.url === `/api/providers/${STORED_CREDENTIAL.id}` && call.method === "PATCH") {
      writes.push(call.body);
      row = { ...row, name: (call.body as { name?: string }).name ?? row.name };
      return json({ provider: row });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<Providers kind="download-client" />);
  await screen.findByText(STORED_CREDENTIAL.name);
  fireEvent.click(screen.getByRole("button", { name: "Add client" }));
  await screen.findByRole("option", { name: "SABnzbd" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  assert.ok(screen.getByRole("heading", { name: "Edit Stored newsreader" }));

  const save = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  assert.equal(
    screen.queryByText(/Still needed/),
    null,
    "the edit keeps the stored credential, so it is not asked for again",
  );
  assert.equal(save().disabled, true, "an unchanged edit has nothing to send");

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed newsreader" } });
  await waitFor(() => assert.equal(save().disabled, false, "a rename alone is a complete edit"));
  fireEvent.click(save());
  await screen.findByText("Renamed newsreader");

  assert.deepEqual(writes, [{ name: "Renamed newsreader" }]);
  assert.ok(!Object.hasOwn(writes[0], "secrets"), "the PATCH carries no secrets key");
});

const TORZNAB: ProviderImplementation = {
  id: "torznab",
  kind: "site",
  label: "Torznab",
  available: true,
  unavailableReason: null,
  settings: [
    {
      field: "baseUrl",
      kind: "url",
      required: true,
      help: "Absolute http or https URL this server can reach.",
    },
    { field: "port", kind: "integer", required: false, min: 1, max: 65535, help: "Optional port override." },
    {
      field: "protocol",
      kind: "enum",
      required: false,
      values: ["torrent", "usenet"],
      help: "What the endpoint serves.",
    },
    {
      field: "privacy",
      kind: "enum",
      required: false,
      values: ["public", "private", "semi-private"],
      help: "Who can see the tracker's traffic.",
    },
    { field: "downloadHosts", kind: "text-list", required: false, help: "Extra bare hosts." },
  ],
  secrets: [{ field: "apiKey", required: false, help: "The indexer's API key." }],
  defaults: { protocol: "torrent", privacy: "public" },
};

const INDEXER_ROW: ProviderView = {
  ...PROVIDER,
  id: "torznab-main",
  kind: "site",
  implementation: "torznab",
  name: "Primary tracker",
  settings: { baseUrl: "https://index.example/api" },
  secrets: { apiKey: "••••f9bc" },
};

const SCRAPED: ProviderImplementation = {
  ...TORZNAB,
  id: "1337x",
  label: "1337x",
  available: false,
  unavailableReason: "definition-required",
};

test("the type menu offers only types this build can build, and the form names what is missing", async () => {
  stub = installFetch((call) => {
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [TORZNAB, SCRAPED] });
    }
    if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<Providers kind="site" inSetup />);
  assert.ok(
    await screen.findByRole("heading", { name: "Add your first site" }),
    "the first row is the form",
  );

  const type = await screen.findByLabelText("Site");
  // The list is visible without typing, and it holds only what this build can
  // build: no disabled "(unavailable)" rows.
  const names = async (): Promise<(string | null)[]> =>
    (await screen.findAllByRole("option")).map((option) => option.firstElementChild?.textContent ?? null);
  assert.deepEqual(
    await names(),
    ["Torznab"],
    "a type this build cannot build is not offered at all",
  );
  assert.doesNotMatch(document.body.textContent ?? "", /\(unavailable\)/);

  // Typing narrows the visible list; choosing an option names the type.
  fireEvent.change(type, { target: { value: "torz" } });
  assert.deepEqual(await names(), ["Torznab"], "typing narrows the visible list");
  fireEvent.mouseDown(screen.getByRole("option", { name: "Torznab" }));
  const name = screen.getByLabelText<HTMLInputElement>("Name");
  assert.equal(name.value, "Torznab", "the chosen type supplies the name");

  // The descriptor's help is a hint that survives typing, not a placeholder.
  assert.match(document.body.textContent ?? "", /Absolute http or https URL this server can reach/);

  const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add" });
  assert.equal(add.disabled, true);
  assert.match(document.body.textContent ?? "", /Still needed: Address\./, "the form says what it wants");

  fireEvent.change(screen.getByLabelText("Torznab address"), {
    target: { value: "https://index.example/api" },
  });
  await waitFor(() => assert.equal(add.disabled, false));
  assert.equal(screen.queryByText(/Still needed/), null);

  // Setup asks only what a person knows. Protocol and privacy are facts of the
  // chosen type, and the optional knobs keep their defaults until Indexers.
  assert.equal(screen.queryByLabelText("Protocol"), null, "the type already names the protocol");
  assert.equal(screen.queryByLabelText("Privacy"), null, "privacy is a fact, not a first-run choice");
  assert.equal(screen.queryByLabelText("Download hosts"), null);
  assert.equal(screen.queryByText(/More options/), null);
  assert.ok(screen.getByLabelText("API key"), "the credential stays");
  assertNoForbiddenText();
});

test("the manager form still asks for protocol, privacy and the optional knobs", async () => {
  stub = installFetch((call) => {
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [TORZNAB] });
    }
    if (call.url === "/api/providers?kind=site") return json({ providers: [], count: 0 });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<Providers kind="site" />);
  // The manager page keeps the add form folded until asked for it.
  assert.equal(screen.queryByLabelText("Implementation"), null);
  fireEvent.click(await screen.findByRole("button", { name: "Add site" }));

  const type = await screen.findByLabelText("Implementation");
  fireEvent.change(type, { target: { value: "torz" } });
  fireEvent.mouseDown(screen.getByRole("option", { name: "Torznab" }));

  assert.ok(screen.getByLabelText("Protocol"), "the manager still offers the derived fact");
  assert.ok(screen.getByLabelText("Privacy"));
  assert.match(screen.getByText(/More options/).textContent ?? "", /port, download hosts/);
  assert.ok(screen.getByLabelText("Download hosts"));
  assertNoForbiddenText();
});

test("setup shows a configured row and folds the add form away", async () => {
  stub = installFetch((call) => {
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: [TORZNAB] });
    }
    if (call.url === "/api/providers?kind=site") {
      return json({ providers: [INDEXER_ROW], count: 1 });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<Providers kind="site" inSetup />);
  await screen.findByRole("heading", { name: "Your sites" });
  await waitFor(() =>
    assert.equal(screen.queryByLabelText("Site"), null, "the add form is folded away"),
  );
  assert.ok(screen.getByRole("heading", { name: "Add another site" }), "adding is still offered");

  fireEvent.click(screen.getByRole("button", { name: "Add site" }));
  assert.ok(await screen.findByLabelText("Site"), "the header opens the form again");
  assertNoForbiddenText();
});
