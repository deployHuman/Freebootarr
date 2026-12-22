import "./dom";

import React, { act } from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import DashboardPage from "../app/page";
import EngineDashboardPage from "../app/dashboard/page";
import SetupPage from "../app/setup/page";
import type {
  MediaResponse,
  MediaType,
  ProviderImplementation,
  SetupCheck,
  SetupResponse,
  StorageCandidate,
  StorageDeviceView,
  StorageMountView,
} from "../lib/types";
import {
  assertNoForbiddenText,
  dashboardFixture,
  deferred,
  freezeNow,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;
let unfreeze: (() => void) | null = null;
let restoreTimeZone: (() => void) | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  unfreeze?.();
  unfreeze = null;
  restoreTimeZone?.();
  restoreTimeZone = null;
});

/** Pin what the browser reports as its IANA zone so the test is host-independent. */
function freezeBrowserTimeZone(zone: string): void {
  const original = (
    Intl.DateTimeFormat.prototype as unknown as {
      resolvedOptions: (this: Intl.DateTimeFormat) => Intl.ResolvedDateTimeFormatOptions;
    }
  ).resolvedOptions;
  Intl.DateTimeFormat.prototype.resolvedOptions = function (this: Intl.DateTimeFormat) {
    return { ...original.call(this), timeZone: zone };
  };
  restoreTimeZone = () => {
    Intl.DateTimeFormat.prototype.resolvedOptions = original;
  };
}

function check(id: SetupCheck["id"], ok: boolean, detail: string): SetupCheck {
  return { id, ok, detail };
}

function setupBody(overrides: Partial<SetupResponse> = {}): SetupResponse {
  return {
    firstRun: false,
    checks: [
      check("roots", true, "import.download_root and import.library_root are set and absolute."),
      check("provider", false, "No enabled download client row; a disabled row does not count."),
      check("site", false, "No enabled site row; a disabled row does not count."),
      check("library", false, "No library rows yet; informational only."),
    ],
    ready: false,
    next: "provider",
    search: { enabled: 0, direct: 0, generic: 0, unavailable: 0 },
    ...overrides,
  };
}

function settingsBody(
  downloadRoot: string,
  libraryRoot: string,
  mediaRoots: Partial<Record<MediaType, string>> = {},
): Record<string, unknown> {
  const values = {
    import: { download_root: downloadRoot, library_root: libraryRoot },
    media: {
      music: { library_root: mediaRoots.music ?? "" },
      movie: { library_root: mediaRoots.movie ?? "" },
      tv: { library_root: mediaRoots.tv ?? "" },
    },
  };
  const settings = [
    { key: "import.download_root", value: values.import.download_root },
    { key: "import.library_root", value: values.import.library_root },
    ...Object.entries(values.media).map(([type, media]) => ({
      key: `media.${type}.library_root`,
      value: media.library_root,
    })),
  ];
  return { settings, values, defaults: values, leafKeys: settings.map((row) => row.key), actor: "ui:test" };
}

/** The minimal settings payload plus the described time zone row. */
function timezoneSettingsBody(zone: string, isOverride: boolean): Record<string, unknown> {
  const base = settingsBody("", "");
  return {
    ...base,
    values: {
      ...(base.values as Record<string, unknown>),
      general: { timezone: zone },
    },
    settings: [
      ...(base.settings as unknown[]),
      {
        key: "general.timezone",
        value: zone,
        default: "UTC",
        isOverride,
        kind: "timezone",
        group: "general",
      },
    ],
  };
}

function mediaBody(enabled: readonly MediaType[] = ["music", "movie", "tv"]): MediaResponse {
  return {
    media: [
      { mediaType: "music", enabled: enabled.includes("music"), domains: ["music.release"], library: 3, wanted: 2, settings: 8 },
      { mediaType: "movie", enabled: enabled.includes("movie"), domains: ["movie.feature"], library: 4, wanted: 0, settings: 8 },
      { mediaType: "tv", enabled: enabled.includes("tv"), domains: ["tv.episode"], library: 0, wanted: 1, settings: 8 },
    ],
    enabled: [...enabled],
    count: 3,
  };
}

/**
 * The settings payload with the lookups leafs, masked the way the server sends
 * them: a write-only key is `null` once stored and `""` while blank, never text.
 */
function lookupsBody({
  tmdb = "",
  acoustid = "",
  fingerprint = true,
  enabled = ["music", "movie", "tv"] as readonly MediaType[],
}: {
  tmdb?: string;
  acoustid?: string;
  fingerprint?: boolean;
  enabled?: readonly MediaType[];
} = {}): Record<string, unknown> {
  const base = settingsBody("", "");
  return {
    ...base,
    values: {
      ...(base.values as Record<string, unknown>),
      lookups: {
        tmdb_api_key: tmdb === "" ? "" : null,
        acoustid_api_key: acoustid === "" ? "" : null,
      },
      library: { fingerprint },
    },
    settings: [
      ...(base.settings as unknown[]),
      { key: "lookups.tmdb_api_key", value: tmdb === "" ? "" : null, writeOnly: true },
      { key: "lookups.acoustid_api_key", value: acoustid === "" ? "" : null, writeOnly: true },
      { key: "library.fingerprint", value: fingerprint },
    ],
    enabledMediaTypes: [...enabled],
  };
}

const STORED_MOUNT: StorageMountView = {
  environment: "linux",
  style: "host-mount",
  hostPath: "/mnt/nas/Filmer",
  containerPath: "/media/filmer",
  auth: "guest",
  plannedAt: "2026-12-04T10:00:00.000Z",
};

/** One recorded device; the Folders step reads these rather than the scan. */
function storageDevice(overrides: Partial<StorageDeviceView> = {}): StorageDeviceView {
  return {
    id: "dev-1",
    name: "TrueNAS",
    vendor: "truenas",
    product: "SCALE",
    host: "192.168.77.71",
    addresses: ["192.168.77.71"],
    protocols: ["smb"],
    shares: [
      { protocol: "smb", name: "Filmer", access: "anonymous" },
      { protocol: "smb", name: "Serier", access: "anonymous" },
    ],
    evidence: [{ seen: "port 445 answered an SMB negotiate", strength: "confirm" }],
    confidence: "confirmed",
    discoveredAt: "2026-12-04T09:00:00.000Z",
    lastSeenAt: "2026-12-04T11:55:00.000Z",
    ...overrides,
  };
}

const IMPLEMENTATIONS: ProviderImplementation[] = [
  {
    id: "qbittorrent",
    kind: "download-client",
    label: "qBittorrent",
    available: true,
    unavailableReason: null,
    settings: [],
    secrets: [],
  },
  {
    id: "torznab",
    kind: "site",
    label: "Torznab",
    available: true,
    unavailableReason: null,
    settings: [],
    secrets: [],
  },
];

/**
 * The page's calls. Every route here already exists; the stub answers the shell,
 * the checks, the settings document and the provider manager so a missing
 * fixture fails loudly instead of rendering a half-empty page.
 */
function handlerFor(
  respond: (call: FetchCall) => Response | Promise<Response> | null,
): (call: FetchCall) => Response | Promise<Response> {
  return (call) => {
    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url.startsWith("/api/dashboard")) return json(dashboardFixture());
    if (call.url.startsWith("/api/events?")) return json({ events: [] });
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/setup" && call.method === "GET") return json(setupBody());
    if (call.url === "/api/setup/discoverable" && call.method === "GET") {
      return json({
        apps: [
          { id: "jellyfin", label: "Jellyfin", kind: "media-server", addable: true, addRoute: "/api/integrations" },
          { id: "qbittorrent", label: "qBittorrent", kind: "download-client", addable: true, addRoute: "/api/providers" },
          { id: "sonarr", label: "Sonarr", kind: "manager", addable: true, addRoute: "/api/setup/import/arr" },
          { id: "seerr", label: "Seerr", kind: "manager", addable: false, addRoute: null },
        ],
        count: 4,
      });
    }
    if (call.url === "/api/setup/network" && call.method === "GET") {
      // Advice, not a requirement: no suggestion leaves the scan field empty.
      return json({ target: null, source: null, useful: false, detail: null, candidates: [], commonTargets: [] });
    }
    if (call.url === "/api/setup/verify" && call.method === "POST") {
      const body = call.body as {
        downloadRoot?: string;
        libraryRoot?: string;
        mediaRoots?: Partial<Record<MediaType, string>>;
      };
      const candidates = [
        { key: "import.download_root", path: body.downloadRoot },
        { key: "import.library_root", path: body.libraryRoot },
        ...Object.entries(body.mediaRoots ?? {}).map(([type, path]) => ({
          key: `media.${type}.library_root`,
          path,
        })),
      ];
      const problems = candidates
        .filter((entry) => entry.path === "/does/not/exist")
        .map((entry) => ({ ...entry, reason: "does not exist" }));
      return json({ ok: problems.length === 0, problems, roots: [] });
    }
    if (call.url.startsWith("/api/setup/folders")) {
      // One level for the browser; the picker's own tests cover its behaviour.
      const path = new URL(call.url, "http://localhost").searchParams.get("path");
      if (path !== null) {
        return json({
          listing: { path, parent: "/", origins: false, entries: [], total: 0, truncated: false, unreadable: null },
        });
      }
      return json({
        listing: {
          path: "/",
          parent: null,
          origins: true,
          entries: [
            { name: "mnt", path: "/mnt", mount: true, ephemeral: false, writable: true },
            { name: "srv", path: "/srv", mount: true, ephemeral: false, writable: true },
          ],
          total: 2,
          truncated: false,
          unreadable: null,
        },
      });
    }
    if (call.url === "/api/setup/roots" && call.method === "GET") {
      return json({
        roots: [
          { path: "/", mount: false, ephemeral: true, writable: true, children: ["/data"] },
          { path: "/data", mount: true, ephemeral: false, writable: true, children: [] },
          { path: "/mnt/downloads", mount: true, ephemeral: false, writable: true, children: [] },
          { path: "/mnt/library", mount: true, ephemeral: false, writable: true, children: [] },
          { path: "/srv/downloads", mount: true, ephemeral: false, writable: true, children: [] },
          { path: "/srv/library", mount: true, ephemeral: false, writable: true, children: [] },
        ],
      });
    }
    if (call.url === "/api/media" && call.method === "GET") return json(mediaBody());
    if (call.url === "/api/storage" && call.method === "GET") return json({ devices: [] });
    if (call.url === "/api/storage/mounts/visible" && call.method === "GET") return json({ mounts: [] });
    if (call.url === "/api/setup/storage/suggestions" && call.method === "GET") {
      return json({ suggestions: [] });
    }
    if (call.url === "/api/settings" && call.method === "GET") {
      return json(settingsBody("", ""));
    }
    if (call.url === "/api/providers/implementations") {
      return json({ implementations: IMPLEMENTATIONS });
    }
    if (call.url.startsWith("/api/providers?")) {
      return json({ providers: [], count: 0 });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

function stateOf(container: HTMLElement, id: SetupCheck["id"]): string | null {
  return container.querySelector(`[data-check="${id}"]`)?.getAttribute("data-ok") ?? null;
}

function stepButton(name: RegExp): HTMLElement {
  return within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole("button", { name });
}

async function openFolders(): Promise<void> {
  fireEvent.click(stepButton(/^Folders/));
  await waitFor(() =>
    assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Save folders" }).disabled, false),
  );
}

/** The Discovery card's one address field and one scan button, as the page renders them. */
async function runScanOnPage(): Promise<void> {
  const address = (await screen.findByRole<HTMLInputElement>("textbox", { name: "Address" }));
  fireEvent.change(address, { target: { value: "192.168.1.1" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));
}

/** The folder tabs, which replaced one flat list per purpose. */
function folderTab(name: string): HTMLElement {
  return within(screen.getByRole("tablist", { name: "Folder destinations" })).getByRole("tab", { name });
}

async function openFolderTab(name: string): Promise<HTMLElement> {
  fireEvent.click(folderTab(name));
  return screen.findByRole("tabpanel", { name });
}

/** The one-folder-for-all layout has a single shared picker. */
function chooseSharedLayout(): void {
  fireEvent.click(screen.getByRole("checkbox", { name: "Use one folder for all media" }));
}

/** Open a server path and choose it without saving settings. */
async function typePath(group: HTMLElement, path: string): Promise<void> {
  const picker = within(group);
  fireEvent.click(picker.getByRole("button", { name: "Edit folder path" }));
  const field = picker.getByRole("textbox", { name: "Folder path" });
  fireEvent.change(field, { target: { value: path } });
  fireEvent.click(picker.getByRole("button", { name: "Go" }));
  const use = await picker.findByRole<HTMLButtonElement>("button", { name: /^(Use this folder|Folder selected)$/ });
  await waitFor(() => assert.equal(use.disabled, false));
  fireEvent.click(use);
}

test("a fresh home page opens into a welcome, with optional discovery and dashboard access", async () => {
  const status = deferred<Response>();
  stub = installFetch(handlerFor((call) => call.url === "/api/setup" ? status.promise : null));
  render(<DashboardPage />);
  assert.equal(screen.queryByRole("heading", { name: "Dashboard" }), null);

  status.resolve(json(setupBody({ firstRun: true })));
  await screen.findByRole("heading", { name: "Welcome to Freebootarr.", level: 1 });
  for (const label of [/^Discovery/, /^External lookups/, /^Folders/, /^Download client/, /^Sites/]) {
    assert.ok(stepButton(label));
  }
  assert.equal(
    within(screen.getByRole("navigation", { name: "Setup steps" })).queryByRole("button", { name: /^Media types/ }),
    null,
    "the lookups step replaced the separate media-types step",
  );
  assert.ok(screen.getByRole("button", { name: "Import settings" }));
  assert.equal(stub.calls.some((call) => call.url === "/api/setup/network"), false);

  fireEvent.click(screen.getByRole("button", { name: "Get started" }));
  const heading = screen.getByRole("heading", { name: "Find the apps you already use" });
  assert.equal(document.activeElement, heading);
  assert.equal(stepButton(/^Discovery/).getAttribute("aria-current"), "step");
  assert.equal(
    screen.queryByRole("checkbox", { name: "Consent to probing the range" }),
    null,
    "one scan button, and the sentence above it is the notice",
  );
  assert.match(document.body.textContent ?? "", /Autodetecting your network and the apps on it/);
  assert.ok(screen.getByRole("textbox", { name: "Address" }), "the network field is one address input");
  assert.equal(screen.queryByRole("checkbox", { name: "Music enabled" }), null);

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  assert.ok(await screen.findByText("TMDb credential"));
  // The MusicBrainz contact is the program's own address, so the step has no
  // field for it at all.
  assert.equal(screen.queryByRole("textbox", { name: /Contact URL/i }), null);
  assert.equal(screen.queryByRole("checkbox", { name: "Music enabled" }), null);

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  assert.ok(await screen.findByRole("checkbox", { name: "Music enabled" }));
  assert.equal(screen.queryByRole("textbox", { name: "Address" }), null);
  assert.equal(stub.calls.some((call) => call.method !== "GET"), false, "navigation does not write or scan");

  fireEvent.click(screen.getByRole("button", { name: "Dashboard" }));
  await screen.findByRole("heading", { name: "Dashboard", level: 1 });
  assert.ok(screen.getByRole("link", { name: "Open the setup page" }));
  assertNoForbiddenText();
});

test("the first-run welcome sets the display time zone from the browser when there is no override", async () => {
  freezeBrowserTimeZone("Europe/Stockholm");
  const patches: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        return json(setupBody({ firstRun: true }));
      }
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(timezoneSettingsBody("UTC", false));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patches.push(call.body);
        return json({ changed: ["general.timezone"] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await screen.findByRole("heading", { name: "Welcome to Freebootarr." });
  await waitFor(() =>
    assert.deepEqual(patches, [{
      updates: [{
        key: "general.timezone",
        value: "Europe/Stockholm",
        note: "detected from the browser in /setup",
      }],
    }]),
  );

  const notice = await screen.findByTestId("setup-timezone");
  assert.match(
    notice.textContent ?? "",
    /Display time zone set to Europe\/Stockholm from this browser/,
  );
  assert.equal(
    within(notice).getByRole("link", { name: "Change in Settings" }).getAttribute("href"),
    "/settings?scope=shared&category=general#setting-general.timezone",
  );
  assertNoForbiddenText();
});

test("the first-run welcome keeps an existing time zone override", async () => {
  freezeBrowserTimeZone("Europe/Stockholm");
  const patches: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        return json(setupBody({ firstRun: true }));
      }
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(timezoneSettingsBody("Europe/Berlin", true));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patches.push(call.body);
        return json({ changed: [] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await screen.findByRole("heading", { name: "Welcome to Freebootarr." });
  const notice = await screen.findByTestId("setup-timezone");
  assert.match(notice.textContent ?? "", /Display time zone: Europe\/Berlin/);
  await act(async () => {
    await Promise.resolve();
  });
  assert.equal(patches.length, 0, "an explicit choice is never replaced");
  assertNoForbiddenText();
});

test("a browser zone that already matches the default is not written", async () => {
  freezeBrowserTimeZone("UTC");
  const patches: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        return json(setupBody({ firstRun: true }));
      }
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(timezoneSettingsBody("UTC", false));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patches.push(call.body);
        return json({ changed: [] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await screen.findByRole("heading", { name: "Welcome to Freebootarr." });
  const notice = await screen.findByTestId("setup-timezone");
  assert.match(notice.textContent ?? "", /Display time zone: UTC/);
  await act(async () => {
    await Promise.resolve();
  });
  assert.equal(patches.length, 0, "a matching default needs no override row");
});

test("a returning install does not read settings or write a time zone on the welcome", async () => {
  freezeBrowserTimeZone("Europe/Stockholm");
  stub = installFetch(handlerFor(() => null));
  render(<SetupPage />);

  await screen.findByRole("heading", { name: "Welcome to Freebootarr." });
  assert.equal(
    stub.calls.some((call) => call.url === "/api/settings"),
    false,
    "only a first run reads settings for the browser zone",
  );
  assert.equal(stub.calls.some((call) => call.method !== "GET"), false);
});

test("the home page opens the library for a returning installation", async () => {
  stub = installFetch(handlerFor((call) => {
    if (call.url.startsWith("/api/library/catalog?")) {
      return json({
        titles: [],
        page: { limit: 50, offset: 0, returned: 0 },
        counts: { titles: 0, owned: 0, partial: 0, wanted: 0, missing: 0, never: 0 },
      });
    }
    return null;
  }));
  render(<DashboardPage />);
  await screen.findByRole("heading", { name: "Library", level: 1 });
  assert.equal(screen.queryByRole("heading", { name: "Welcome to Freebootarr." }), null);
});

test("the engine dashboard keeps a route of its own without a limitations card", async () => {
  stub = installFetch(handlerFor(() => null));
  render(<EngineDashboardPage />);
  await screen.findByRole("heading", { name: "Dashboard", level: 1 });
  assert.equal(screen.queryByText("Feature limitations"), null);
});

test("the setup page sends the network the field built, not the raw device address", async () => {
  // This drives the real `/setup` page and the real Ipv4 control. The fetch
  // stub is the HTTP boundary: whatever the card posts here is what the route
  // would receive, so the address/prefix composition is tested form-wise.
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        return json(setupBody({ firstRun: true }));
      }
      if (call.url === "/api/setup/network" && call.method === "GET") {
        return json({
          target: "192.168.1.0/24",
          source: "opened-on",
          useful: true,
          detail: "You opened this page on 192.168.1.0/24, so that is your network.",
          candidates: [],
          commonTargets: [],
        });
      }
      if (call.url === "/api/setup/scan" && call.method === "POST") {
        return json({ hosts: ["192.168.1.0"], ports: [8096], candidates: [], probes: 20, durationMs: 1, hint: null });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await screen.findByRole("heading", { name: "Welcome to Freebootarr." });
  fireEvent.click(screen.getByRole("button", { name: "Get started" }));

  const address = (await screen.findByLabelText<HTMLInputElement>("Address"));
  await waitFor(() => assert.equal(address.value, "192.168.1.0"));
  assert.equal(document.querySelector("[data-ipv4-prefix]")?.textContent, "/24");

  fireEvent.change(address, { target: { value: "192.168.1.1" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await waitFor(() => assert.ok(stub?.calls.some((call) => call.url === "/api/setup/scan")));
  const scan = stub.calls.find((call) => call.url === "/api/setup/scan");
  assert.deepEqual(scan?.body, { target: "192.168.1.0/24", consent: true, includeStorage: true, persist: true });
  assert.equal(
    stub.calls.some((call) => call.url === "/api/setup/network/detect"),
    false,
    "a useful range already on the page is swept without asking the router again",
  );
  assertNoForbiddenText();
});

test("an empty field on the setup page asks the router, then scans what it found", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        return json(setupBody({ firstRun: true }));
      }
      if (call.url === "/api/setup/network" && call.method === "GET") {
        return json({
          target: null,
          source: null,
          useful: false,
          detail: null,
          candidates: [],
          commonTargets: [],
        });
      }
      if (call.url === "/api/setup/network/detect" && call.method === "POST") {
        return json({
          probed: ["10.20.30.1:80"],
          answers: [{ host: "10.20.30.1", port: 80, via: "open", label: "most home routers" }],
          gateway: { host: "10.20.30.1", port: 80, via: "open", label: "most home routers" },
          target: "10.20.30.0/24",
          source: "gateway",
          useful: true,
          detail: "10.20.30.1:80 answered, so your devices are on 10.20.30.0/24.",
          summary: "Found 10.20.30.0/24 through your router at 10.20.30.1.",
          candidates: [],
          commonTargets: [],
          durationMs: 1,
        });
      }
      if (call.url === "/api/setup/scan" && call.method === "POST") {
        return json({ hosts: ["10.20.30.0"], ports: [8096], candidates: [], probes: 20, durationMs: 1, hint: null });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await screen.findByRole("heading", { name: "Welcome to Freebootarr." });
  fireEvent.click(screen.getByRole("button", { name: "Get started" }));

  const address = (await screen.findByLabelText<HTMLInputElement>("Address"));
  await waitFor(() => assert.equal(address.value, ""));
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await waitFor(() => assert.ok(stub?.calls.some((call) => call.url === "/api/setup/scan")));
  const detectAt = stub.calls.findIndex((call) => call.url === "/api/setup/network/detect");
  const scanAt = stub.calls.findIndex((call) => call.url === "/api/setup/scan");
  assert.ok(detectAt >= 0, "the router was asked");
  assert.ok(scanAt > detectAt, "the sweep follows the answer, not the empty field");
  assert.deepEqual(stub.calls[detectAt]?.body, { consent: true });
  assert.deepEqual(stub.calls[scanAt]?.body, { target: "10.20.30.0/24", consent: true, includeStorage: true, persist: true });
  assert.equal(address.value, "10.20.30.0", "the found range is now in the field");
  assertNoForbiddenText();
});

test("resume follows the server's next check and review shows what still needs setup", async () => {
  stub = installFetch(handlerFor(() => null));
  const { container } = render(<SetupPage />);

  await waitFor(() => assert.equal(stateOf(container, "roots"), "true"));
  assert.equal(stateOf(container, "provider"), "false");
  assert.equal(stateOf(container, "site"), "false");

  fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));
  assert.ok(await screen.findByRole("option", { name: "qBittorrent" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  assert.ok(await screen.findByRole("option", { name: "Torznab" }));
  fireEvent.click(screen.getByRole("button", { name: "Review setup" }));
  assert.ok(screen.getByRole("heading", { name: "Review your setup" }));
  assert.match(
    screen.getByTestId("setup-review-search").textContent ?? "",
    /Search service: 0 enabled sites/,
    "the review repeats the counts without turning them into a check",
  );
  assert.equal(screen.queryByRole("link", { name: "Open dashboard" }), null);
  fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));
  assert.equal(stepButton(/^Download client/).getAttribute("aria-current"), "step");
  assertNoForbiddenText();
});

test("a ready installation can go to the dashboard even with an empty library", async () => {
  stub = installFetch(handlerFor((call) => {
    if (call.url !== "/api/setup") return null;
    const report = setupBody();
    return json({
      ...report,
      ready: true,
      next: null,
      checks: report.checks.map((entry) => entry.id === "library" ? entry : { ...entry, ok: true }),
    });
  }));
  render(<SetupPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Review setup" }));
  assert.ok(screen.getByRole("heading", { name: "You’re ready to go." }));
  assert.equal(screen.getByRole("link", { name: "Open dashboard" }).getAttribute("href"), "/dashboard");
  assert.match(screen.getByText(/An empty library is fine/).textContent ?? "", /as you import/);
});

test("saving the roots reloads the first-run report without leaving the wizard", async () => {
  let sent: unknown = null;
  let setupReads = 0;

  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        setupReads += 1;
        return json(setupBody({ firstRun: sent === null }));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        sent = call.body;
        return json({ changed: ["import.download_root", "import.library_root"] });
      }
      return null;
    }),
  );

  const { container } = render(<DashboardPage />);
  await screen.findByRole("heading", { name: "Welcome to Freebootarr.", level: 1 });
  await openFolders();

  const download = await screen.findByRole("group", { name: "Download folder" });
  await typePath(download, "/srv/downloads");
  chooseSharedLayout();
  const library = await screen.findByRole("group", { name: "Library folder" });
  await typePath(library, "/srv/library");

  const save = screen.getByRole("button", { name: "Save folders" });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, {
      updates: [
        { key: "import.download_root", value: "/srv/downloads" },
        { key: "import.library_root", value: "/srv/library" },
      ],
    }),
  );

  // A successful save reads the checks again; nothing polls between saves.
  await waitFor(() => assert.equal(setupReads, 2));
  await waitFor(() =>
    assert.match(container.textContent ?? "", /Saved 2 settings\./),
  );
  assert.ok(screen.getByRole("heading", { name: "Give your library a home" }));

  assertNoForbiddenText();
});

test("the stored roots seed the form, and the checks are not re-read on their own", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(settingsBody("/mnt/downloads", "/mnt/library", { movie: "/mnt/movies" }));
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  const download = await screen.findByRole("group", { name: "Download folder" });
  await waitFor(() => assert.ok(within(download).getByText("/mnt/downloads")));
  const movies = await openFolderTab("Movies");
  await waitFor(() => assert.ok(within(movies).getByText("/mnt/movies")));

  const reads = stub.calls.filter((call) => call.url === "/api/setup").length;
  assert.equal(reads, 1, "the checks are read once on mount, not polled");
});

test("browsing leaves the saved path alone, and only saving promotes the selected path", async () => {
  let saved = "/srv/downloads";
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/settings" && call.method === "GET") {
      return json(settingsBody(saved, ""));
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      saved = "/mnt";
      assert.deepEqual(call.body, { updates: [{ key: "import.download_root", value: saved }] });
      return json({ changed: ["import.download_root"] });
    }
    if (call.url === "/api/setup/folders?path=%2Fmnt") {
      return json({
        listing: {
          path: "/mnt", parent: "/", origins: false, entries: [], total: 0, truncated: false, unreadable: null,
        },
      });
    }
    return null;
  }));

  render(<SetupPage />);
  await openFolders();
  const download = within(await screen.findByRole("group", { name: "Download folder" }));
  const summary = download.getByRole("status", { name: "Folder selection" });
  assert.equal(summary.textContent, "Saved folder: /srv/downloads");

  const places = within(download.getByRole("region", { name: "Folder contents" }));
  fireEvent.click(await places.findByRole("button", { name: "mnt" }));
  const use = download.getByRole<HTMLButtonElement>("button", { name: "Use this folder" });
  await waitFor(() => assert.equal(use.disabled, false));
  assert.equal(summary.textContent, "Saved folder: /srv/downloads");
  fireEvent.click(use);
  assert.match(summary.textContent ?? "", /Selected folder \(not saved\): \/mnt/);
  assert.equal(stub.calls.filter((call) => call.method !== "GET").length, 0);

  fireEvent.click(screen.getByRole("button", { name: "Save folders" }));
  await screen.findByText("Saved 1 setting.");
  await waitFor(() => {
    const saved = within(summary).getByText("/mnt", { selector: "code" });
    assert.equal(saved.parentElement?.textContent, "Saved folder: /mnt");
    assert.doesNotMatch(summary.textContent ?? "", /not saved/);
  });
  assert.equal(within(summary).getAllByText("/mnt").length, 1);
  assert.doesNotMatch(summary.textContent ?? "", /not saved|\/srv\/downloads/);
});

test("the Folders step leads with the shared Network storage inventory and keeps folder edits separate", async () => {
  unfreeze = freezeNow();
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage" && call.method === "GET") {
        return json({
          devices: [
            storageDevice(),
            storageDevice({
              id: "dev-2",
              name: "Old NAS",
              host: "192.168.77.72",
              mount: STORED_MOUNT,
              mountState: "mounted",
            }),
          ],
        });
      }
      if (call.url === "/api/storage/mounts/visible" && call.method === "GET") {
        return json({
          mounts: [{
            path: "/mnt/nas/Musik",
            source: "//192.168.77.74/Musik",
            share: { protocol: "smb", host: "192.168.77.74", name: "Musik" },
            mode: "ro",
            usedBy: ["music"],
            matches: [],
          }],
        });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  const tablist = within(screen.getByRole("tablist", { name: "Folder destinations" }));
  const network = await tablist.findByRole("tab", { name: "Network storage" });
  assert.equal(tablist.getAllByRole("tab")[0], network, "the storage tab leads the strip");
  assert.equal(network.getAttribute("aria-selected"), "false");

  const downloads = tablist.getByRole("tab", { name: "Downloads" });
  downloads.focus();
  fireEvent.keyDown(downloads, { key: "Home" });
  assert.equal(document.activeElement, network);
  const panel = await screen.findByRole("tabpanel", { name: "Network storage" });
  assert.equal(network.getAttribute("aria-selected"), "true");
  assert.equal(screen.queryByRole("button", { name: "Save folders" }), null);
  assert.equal(screen.queryByRole("checkbox", { name: "Use one folder for all media" }), null);

  assert.ok(await within(panel).findByRole("heading", { name: "Available to Freebootarr" }));
  assert.ok(within(panel).getByText("//192.168.77.74/Musik"));
  assert.ok(within(panel).getByText("/mnt/nas/Musik"));
  assert.ok(within(panel).getByText("Music"));
  assert.ok(within(panel).getByText("Read-only"));
  assert.ok(within(panel).getByRole("heading", { name: "Discovered file servers", level: 3 }));
  assert.ok(within(panel).getByRole("heading", { name: "TrueNAS" }));
  assert.ok(within(panel).getByText("192.168.77.71"));
  assert.ok(within(panel).getByRole("heading", { name: "Old NAS" }));
  assert.ok(within(panel).getByRole("link", { name: "Storage" }));

  assertNoForbiddenText();
});

test("the Folders step can see a live mount without a recorded device or suggestion", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage/mounts/visible" && call.method === "GET") {
        return json({
          mounts: [{
            path: "/downloads",
            source: "//nas-lab/Dump/downloading",
            share: { protocol: "smb", host: "nas-lab", name: "Dump" },
            mode: "rw",
            usedBy: ["download"],
            matches: [],
          }],
        });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();
  const tablist = within(screen.getByRole("tablist", { name: "Folder destinations" }));
  fireEvent.click(await tablist.findByRole("tab", { name: "Network storage" }));
  const panel = await screen.findByRole("tabpanel", { name: "Network storage" });
  assert.ok(await within(panel).findByText("//nas-lab/Dump/downloading"));
  assert.ok(await within(panel).findByText("Read/write"));
});

test("a device whose planned mount is missing still needs the storage tab", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/storage" && call.method === "GET") {
        return json({
          devices: [storageDevice({ mount: STORED_MOUNT, mountState: "missing" })],
        });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  const tablist = within(screen.getByRole("tablist", { name: "Folder destinations" }));
  fireEvent.click(await tablist.findByRole("tab", { name: "Network storage" }));

  const panel = await screen.findByRole("tabpanel", { name: "Network storage" });
  assert.match((await within(panel).findByText(/Expected mount not visible at/)).textContent ?? "", /\/media\/filmer/);
  assert.ok(within(panel).getByRole("button", { name: "Set up mounting…" }));
});

test("a scan that records a device makes the tab appear in a Folders step opened earlier", async () => {
  const found: StorageCandidate = {
    host: "192.168.77.71",
    name: "truenas",
    vendor: "truenas",
    label: "TrueNAS",
    confidence: "confirmed",
    protocols: ["smb"],
    shares: [{ protocol: "smb", name: "Filmer", access: "anonymous" }],
    evidence: [{ seen: "port 445 answered an SMB negotiate", strength: "confirm" }],
  };
  let scanned = false;
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup/scan" && call.method === "POST") {
        scanned = true;
        const lines = [
          { type: "progress", done: 1, total: 1, host: found.host, found: 0, candidates: [], answers: [] },
          { type: "progress", done: 1, total: 1, host: found.host, found: 0, candidates: [], answers: [], storage: [found] },
          {
            type: "report",
            report: {
              hosts: [found.host],
              ports: [445],
              candidates: [],
              answers: [],
              probes: 4,
              durationMs: 500,
              hint: null,
              storage: [found],
            },
          },
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join("");
        return new Response(lines, {
          status: 200,
          headers: { "content-type": "application/x-ndjson; charset=utf-8" },
        });
      }
      if (call.url === "/api/storage" && call.method === "GET") {
        // The scan is what records the row, so the route has nothing before it.
        return json({ devices: scanned ? [storageDevice()] : [] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();
  const tablist = within(screen.getByRole("tablist", { name: "Folder destinations" }));
  await waitFor(() =>
    assert.ok(stub?.calls.some((call) => call.url === "/api/storage"), "the step read the list"),
  );
  assert.equal(tablist.queryByRole("tab", { name: /Network storage/ }), null);

  fireEvent.click(stepButton(/^Discovery/));
  await runScanOnPage();
  assert.ok(await screen.findByText(/1 file server found/));
  assert.deepEqual(
    stub.calls.find((call) => call.url === "/api/setup/scan")?.body,
    { target: "192.168.1.0/24", consent: true, includeStorage: true, persist: true },
    "the wizard asks the route to record what it confirmed",
  );

  fireEvent.click(stepButton(/^Folders/));
  assert.ok(
    await tablist.findByRole("tab", { name: "Network storage" }),
    "the recorded device reaches a Folders step that was already open",
  );
});

test("the Folders step offers each enabled type with its library count", async () => {
  stub = installFetch(handlerFor(() => null));

  render(<SetupPage />);
  await openFolders();

  const music = (await screen.findByLabelText<HTMLInputElement>("Music enabled"));
  const movie = screen.getByLabelText<HTMLInputElement>("Movie enabled");
  const tv = screen.getByLabelText<HTMLInputElement>("TV enabled");
  assert.equal(music.checked, true);
  assert.equal(movie.checked, true);
  assert.equal(tv.checked, true);

  const text = document.body.textContent ?? "";
  assert.match(text, /What do you collect\?/);
  assert.match(text, /3 in library/);
  assert.match(text, /4 in library/);
  assert.match(text, /without deleting anything/);
  assert.match(text, /Changes are saved as you make them/);

  assertNoForbiddenText();
});

test("a toggle on the Folders row writes exactly one PATCH for that type's setting and re-reads the report", async () => {
  const patches: unknown[] = [];
  let musicEnabled = true;
  let mediaReads = 0;
  let setupReads = 0;

  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/media" && call.method === "GET") {
        mediaReads += 1;
        return json(mediaBody(musicEnabled ? ["music", "movie", "tv"] : ["movie", "tv"]));
      }
      if (call.url === "/api/setup" && call.method === "GET") {
        setupReads += 1;
        return null;
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patches.push(call.body);
        musicEnabled = false;
        return json({ changed: ["media.music.enabled"] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  const music = (await screen.findByLabelText<HTMLInputElement>("Music enabled"));
  const mediaBefore = mediaReads;
  const setupBefore = setupReads;

  fireEvent.click(music);

  await waitFor(() => assert.equal(patches.length, 1));
  assert.deepEqual(patches, [
    { updates: [{ key: "media.music.enabled", value: false, note: "set from /setup" }] },
  ]);
  // One write, to the settings route: there is no second write path per type.
  assert.equal(stub.calls.filter((call) => call.method === "PATCH").length, 1);
  assert.equal(
    stub.calls.filter((call) => call.url.startsWith("/api/media/")).length,
    0,
    "the switch has no per-type write route",
  );

  // The card re-reads the report and the setup checks; nothing polls.
  await waitFor(() => assert.ok(mediaReads > mediaBefore));
  await waitFor(() => assert.equal(setupReads, setupBefore + 1));
  await waitFor(() => assert.equal(music.checked, false));

  assertNoForbiddenText();
});

test("the setup steps replace Media types with External lookups", async () => {
  stub = installFetch(handlerFor(() => null));
  render(<SetupPage />);

  const nav = screen.getByRole("navigation", { name: "Setup steps" });
  assert.ok(await within(nav).findByRole("button", { name: /^External lookups/ }));
  assert.equal(within(nav).queryByRole("button", { name: /^Media types/ }), null);
  assert.deepEqual(
    within(nav).getAllByRole("button").map((button) => button.querySelector(".setup-step-label")?.textContent),
    ["Discovery", "External lookups", "Folders", "Download client", "Sites"],
  );
});

test("disabling the active type moves the pane and removes its tab", async () => {
  let enabled: MediaType[] = ["music", "movie", "tv"];
  // The settings write is followed by a `/api/media` re-read. Waiting for that
  // exact reply and then flushing React is deterministic; a retrying `waitFor`
  // around a fetch that is still in flight is not, in this harness.
  const refetched = deferred<void>();
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/media" && call.method === "GET") {
        if (!enabled.includes("music")) refetched.resolve();
        return json(mediaBody(enabled));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        enabled = enabled.filter((type) => type !== "music");
        return json({ changed: ["media.music.enabled"] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();
  await openFolderTab("Music");
  assert.equal(folderTab("Music").getAttribute("aria-selected"), "true");

  fireEvent.click(screen.getByLabelText("Music enabled"));

  await refetched.promise;
  await act(async () => {});

  const tabs = screen.getByRole("tablist", { name: "Folder destinations" });
  assert.equal(within(tabs).queryByRole("tab", { name: "Music" }), null);
  assert.equal(folderTab("Movies").getAttribute("aria-selected"), "true");
  assert.ok(screen.getByRole("tabpanel", { name: "Movies" }));

  assertNoForbiddenText();
});

const TMDB_SECRET = "tmdb-secret-that-must-never-render";

test("a saved write-only key shows Configured and never renders its value", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "GET") {
        const body = lookupsBody({ tmdb: TMDB_SECRET });
        // Adversarial payload: even a leak in `values` must not reach the screen.
        const values = body.values as Record<string, Record<string, unknown>>;
        values.lookups = { ...(values.lookups ?? {}), tmdb_api_key: TMDB_SECRET };
        return json(body);
      }
      return null;
    }),
  );

  render(<SetupPage />);
  fireEvent.click(stepButton(/^External lookups/));

  const label = await screen.findByText("TMDb credential");
  const row = label.closest<HTMLElement>("[data-lookup]");
  assert.ok(row);
  assert.ok(within(row).getByText("Configured"));
  const input = within(row).getByLabelText<HTMLInputElement>("TMDb credential");
  assert.equal(input.value, "", "a stored secret is never echoed");
  assert.equal(input.placeholder, "Replace the saved key");
  assert.equal((document.body.textContent ?? "").includes(TMDB_SECRET), false);

  // MusicBrainz has no field at all: the contact identifies the program.
  assert.equal(document.body.textContent?.includes("Contact URL"), false);
  // The fingerprint row names the key it depends on; "the key above" was wrong
  // once Cover Art Archive sat between them.
  const fingerprintHint = screen.getByText(/Uses fpcalc and the AcoustID key/);
  assert.doesNotMatch(fingerprintHint.textContent ?? "", /above/);

  // The step says why it is asking before it asks.
  const why = screen.getByTestId("lookups-why");
  assert.match(why.textContent ?? "", /Why a key\?/);
  assert.match(why.textContent ?? "", /sent to that service\s+and nowhere else/);
  assertNoForbiddenText();
});

test("a blank secret draft is untouched, and only Remove sends the empty value", async () => {
  let stored: string | null = TMDB_SECRET;
  const patches: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(lookupsBody({ tmdb: stored ?? "", acoustid: "acoustid-secret" }));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patches.push(call.body);
        const updates = (call.body as { updates: { key: string; value: unknown }[] }).updates;
        if (updates.some((update) => update.key === "lookups.tmdb_api_key" && update.value === "")) {
          stored = null;
        }
        return json({ changed: updates.map((update) => update.key) });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  fireEvent.click(stepButton(/^External lookups/));
  const label = await screen.findByText("TMDb credential");
  const row = label.closest<HTMLElement>("[data-lookup]");
  assert.ok(row);

  fireEvent.click(screen.getByRole("button", { name: "Save lookups" }));
  await screen.findByText("Nothing changed, so no key was written.");
  assert.equal(patches.length, 0, "a blank draft is untouched, not a clear");

  fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
  const warning = screen.getByRole("alert");
  assert.match(warning.textContent ?? "", /environment variable/);
  assert.equal(patches.length, 0, "the warning precedes the write");

  fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
  await waitFor(() => assert.equal(patches.length, 1));
  assert.deepEqual(patches, [
    { updates: [{ key: "lookups.tmdb_api_key", value: "", note: "set from /setup" }] },
  ]);
  await waitFor(() => assert.ok(within(row).getByText("Not configured")));

  assertNoForbiddenText();
});

test("Skip for now leaves the lookups step without a write", async () => {
  stub = installFetch(handlerFor(() => null));
  render(<SetupPage />);
  fireEvent.click(stepButton(/^External lookups/));

  fireEvent.click(await screen.findByRole("button", { name: "Skip for now" }));
  await waitFor(() => assert.equal(stepButton(/^Folders/).getAttribute("aria-current"), "step"));
  assert.ok(screen.getByRole("heading", { name: "Give your library a home" }));
  assert.equal(stub.calls.some((call) => call.method !== "GET"), false, "skipping writes nothing");
});

test("Test probes the stored key and shows the provider's answer", async () => {
  let answer: { ok: boolean; status: number | null; reason: string | null } = {
    ok: true,
    status: 200,
    reason: null,
  };
  const prods: string[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(lookupsBody({ tmdb: TMDB_SECRET, acoustid: "acoustid-secret" }));
      }
      if (call.url === "/api/metadata/providers/tmdb/probe" && call.method === "POST") {
        prods.push(call.url);
        return json({ provider: "tmdb", ...answer });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  fireEvent.click(stepButton(/^External lookups/));
  const label = await screen.findByText("TMDb credential");
  const row = label.closest<HTMLElement>("[data-lookup]");
  assert.ok(row);

  fireEvent.click(within(row).getByRole("button", { name: "Test" }));
  assert.ok(await within(row).findByText("Answered (200)"));
  assert.deepEqual(prods, ["/api/metadata/providers/tmdb/probe"]);

  answer = { ok: false, status: 401, reason: "TMDB refused the request for configuration" };
  fireEvent.click(within(row).getByRole("button", { name: "Test" }));
  assert.ok(await within(row).findByText(/TMDB refused.*\(401\)/));
  assert.equal((document.body.textContent ?? "").includes(TMDB_SECRET), false);

  // Every lookup row offers both its own probe and its own save action.
  for (const label of ["OMDb API key", "Fanart.tv API key", "AcoustID application key"]) {
    const lookupRow = screen.getByText(label).closest<HTMLElement>("[data-lookup]");
    assert.ok(lookupRow, `missing lookup row ${label}`);
    assert.ok(within(lookupRow).getByRole("button", { name: "Test" }));
    assert.ok(within(lookupRow).getByRole("button", { name: "Save" }));
  }

  assertNoForbiddenText();
});

test("the lookup rows link to the provider pages in a new tab", async () => {
  stub = installFetch(handlerFor(() => null));
  render(<SetupPage />);
  fireEvent.click(stepButton(/^External lookups/));
  await screen.findByText("TMDb credential");

  for (const { name, href } of [
    { name: "Open TMDb's API settings", href: "https://www.themoviedb.org/settings/api" },
    { name: "Create an AcoustID application", href: "https://acoustid.org/new-application" },
    { name: "coverartarchive.org", href: "https://coverartarchive.org/" },
  ]) {
    const link = screen.getByRole("link", { name });
    assert.equal(link.getAttribute("href"), href);
    assert.equal(link.getAttribute("target"), "_blank");
    assert.equal(link.getAttribute("rel"), "noreferrer");
  }
});

test("the TMDb row collapses behind a disclosure while films and TV are off", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "GET") return json(lookupsBody({ enabled: ["music"] }));
      return null;
    }),
  );

  render(<SetupPage />);
  fireEvent.click(stepButton(/^External lookups/));

  const summary = await screen.findByText("Also configure films and TV");
  const disclosure = summary.closest("details");
  assert.ok(disclosure);
  assert.equal(disclosure.open, false);
  assert.ok(
    within(disclosure).getByLabelText("TMDb credential"),
    "the row is reachable rather than retired",
  );
});

test("a stale root on a disabled type does not force the shared switch off", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/media" && call.method === "GET") return json(mediaBody(["music", "movie"]));
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(settingsBody("/downloads", "/library", { tv: "/stale/tv" }));
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  assert.equal(screen.getByRole("checkbox", { name: "Use one folder for all media" }).checked, true);
  assert.ok(screen.getByRole("tab", { name: "Shared folder" }));
  assert.equal(
    within(screen.getByRole("tablist", { name: "Folder destinations" })).queryByRole("tab", { name: "TV shows" }),
    null,
    "a disabled type loses its tab",
  );
});

test("choosing the shared folder never clears a disabled type's stored root", async () => {
  const patches: unknown[] = [];
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/media" && call.method === "GET") return json(mediaBody(["music", "movie"]));
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(settingsBody("/downloads", "", { music: "/music", tv: "/stale/tv" }));
      }
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patches.push(call.body);
        return json({ changed: ["import.library_root", "media.music.library_root"] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();
  chooseSharedLayout();
  fireEvent.click(screen.getByRole("button", { name: "Save folders" }));
  await screen.findByText("Saved 2 settings.");

  const verify = stub.calls.find((call) => call.url === "/api/setup/verify");
  assert.ok(verify);
  assert.equal(
    (verify.body as { mediaRoots: Record<string, string> }).mediaRoots.tv,
    "/stale/tv",
    "the hidden type's root is written back as it was stored",
  );
  const updates = (patches[0] as { updates: { key: string; value: unknown }[] }).updates;
  assert.equal(updates.some((update) => update.key === "media.tv.library_root"), false);
});

test("with every type off the Folders step says only downloads are managed", async () => {
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/media" && call.method === "GET") return json(mediaBody([]));
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  assert.match(
    document.body.textContent ?? "",
    /Only downloads will be managed\. Turn a type back on in Settings → Music \/ Movies \/ TV → Library & quality\./,
  );
  assert.equal(folderTab("Downloads").getAttribute("aria-selected"), "true");
  assertNoForbiddenText();
});

test("Save is refused when the preflight says a root cannot be written", async () => {
  let patched = false;
  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/settings" && call.method === "PATCH") {
        patched = true;
        return json({ changed: [] });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();

  const download = await screen.findByRole("group", { name: "Download folder" });
  await typePath(download, "/mnt/downloads");
  chooseSharedLayout();
  const library = await screen.findByRole("group", { name: "Library folder" });
  // Typing is how a path the discovery does not list is entered — and the only
  // way to name one that does not exist.
  await typePath(library, "/does/not/exist");

  const save = screen.getByRole("button", { name: "Save folders" });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() => assert.match(document.body.textContent ?? "", /does not exist/));
  assert.equal(patched, false, "nothing is written when the preflight fails");
  assertNoForbiddenText();
});

test("Save shows the mount warning, still saves the roots and clears the warning on edit", async () => {
  let libraryRoot = "";
  const patches: unknown[] = [];
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/settings" && call.method === "GET") {
      return json(settingsBody("/mnt/downloads", libraryRoot));
    }
    if (call.url === "/api/setup/verify" && call.method === "POST") {
      return json({
        ok: true,
        roots: [],
        problems: [],
        warnings: [{
          key: "import.library_root",
          path: "/mnt/library",
          code: "separate-mounts",
          downloadMount: "/mnt/downloads",
          libraryMount: "/mnt/library",
          reason: "Imports will copy files instead of hardlinking them.",
        }],
      });
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      patches.push(call.body);
      libraryRoot = "/mnt/library";
      return json({ changed: ["import.library_root"] });
    }
    return null;
  }));

  render(<SetupPage />);
  await openFolders();
  chooseSharedLayout();
  const library = await screen.findByRole("group", { name: "Library folder" });
  await typePath(library, "/mnt/library");
  fireEvent.click(screen.getByRole("button", { name: "Save folders" }));

  await screen.findByText("Saved 1 setting.");
  assert.deepEqual(patches, [{ updates: [{ key: "import.library_root", value: "/mnt/library" }] }]);
  const warning = screen.getByRole("status", { name: "Folder warnings" });
  assert.match(warning.textContent ?? "", /\/mnt\/library: Imports will copy files/);

  await typePath(await screen.findByRole("group", { name: "Library folder" }), "/mnt/downloads");
  assert.equal(warning.textContent, "");
});

test("setup verifies a scoped destination and clears it explicitly when using the shared root", async () => {
  let movieRoot = "/mnt/movies";
  const patches: unknown[] = [];
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/settings" && call.method === "GET") {
      return json(settingsBody("/mnt/downloads", "/mnt/library", { movie: movieRoot }));
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      patches.push(call.body);
      movieRoot = "";
      return json({ changed: ["media.movie.library_root"] });
    }
    return null;
  }));
  render(<SetupPage />);
  await openFolders();

  const movies = await openFolderTab("Movies");
  await waitFor(() => assert.ok(within(movies).getByText("/mnt/movies")));
  await typePath(movies, "/does/not/exist");
  fireEvent.click(screen.getByRole("button", { name: "Save folders" }));
  await screen.findByText(/media\.movie\.library_root.*does not exist/);
  assert.deepEqual(patches, []);
  assert.deepEqual(stub.calls.find((call) => call.url === "/api/setup/verify")?.body, {
    downloadRoot: "/mnt/downloads",
    libraryRoot: "/mnt/library",
    mediaRoots: { music: "", movie: "/does/not/exist", tv: "" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Use the shared folder instead" }));
  fireEvent.click(screen.getByRole("button", { name: "Save folders" }));
  await screen.findByText("Saved 1 setting.");
  assert.deepEqual(patches, [{ updates: [{ key: "media.movie.library_root", value: "" }] }]);
  assert.equal(movieRoot, "");
});

test("a pasted settings export is previewed through the dry run and then applied", async () => {
  const applied: unknown[] = [];
  let setupReads = 0;
  let imported = false;

  stub = installFetch(
    handlerFor((call) => {
      if (call.url === "/api/setup" && call.method === "GET") {
        setupReads += 1;
        return json(setupBody());
      }
      if (call.url === "/api/settings" && call.method === "GET") {
        return json(imported
          ? settingsBody("/srv/downloads", "/srv/library")
          : settingsBody("/srv/downloads", "/mnt/library"));
      }
      if (call.url.startsWith("/api/settings/apply") && call.method === "POST") {
        applied.push({ url: call.url, body: call.body });
        const dryRun = call.url.includes("dryRun=true");
        if (!dryRun) imported = true;
        return json({
          dryRun,
          added: [],
          changed: ["import.library_root"],
          unchanged: [],
          applied: dryRun ? [] : ["import.library_root"],
        });
      }
      return null;
    }),
  );

  render(<SetupPage />);
  await openFolders();
  const download = await screen.findByRole("group", { name: "Download folder" });
  await waitFor(() => assert.ok(within(download).getByText("/srv/downloads")));
  await typePath(download, "/mnt/downloads");
  // This fixture already stores a library root with no per-type roots, so the
  // step opens in the shared layout.
  assert.equal(screen.getByRole<HTMLInputElement>("checkbox", { name: "Use one folder for all media" }).checked, true);
  await openFolderTab("Shared folder");
  await typePath(await screen.findByRole("group", { name: "Library folder" }), "/mnt/library-review");

  fireEvent.click(screen.getByRole("button", { name: "Setup overview" }));
  fireEvent.click(screen.getByRole("button", { name: "Import settings" }));

  const textarea = screen.getByLabelText(/Settings JSON/);
  const document = {
    format: "freebootarr.settings",
    version: 1,
    settings: { "import.library_root": "/srv/library" },
  };
  fireEvent.change(textarea, { target: { value: JSON.stringify(document) } });

  // Apply stays disabled until a preview has answered.
  const apply = screen.getByRole<HTMLButtonElement>("button", { name: /Apply these settings/ });
  assert.equal(apply.disabled, true);

  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByText(/0 new, 1 changed, 0 already at that value/);

  const preview = applied[0] as { url: string; body: unknown } | undefined;
  assert.ok(preview, "the preview sent a request");
  assert.match(preview.url, /dryRun=true/);
  assert.deepEqual(preview.body, document);

  fireEvent.click(screen.getByRole("button", { name: /Apply these settings/ }));
  await screen.findByText(/Applied 1 setting/);

  const write = applied[1] as { url: string; body: unknown } | undefined;
  assert.ok(write, "the apply sent a request");
  assert.equal(write.url.includes("dryRun"), false);
  assert.deepEqual(write.body, document);

  // The wizard re-reads what the import may have changed.
  await waitFor(() => assert.ok(setupReads > 1, "the checks were read again"));
  await openFolders();
  await openFolderTab("Shared folder");
  const selection = (label: string) => within(within(screen.getByRole("group", { name: label }))
    .getByRole("status", { name: "Folder selection" }));
  await waitFor(() =>
    assert.ok(
      selection("Library folder").getByText("/mnt/library-review"),
      "the unsaved library survived the refresh",
    ),
  );
  await openFolderTab("Downloads");
  assert.ok(
    selection("Download folder").getByText("/mnt/downloads"),
    "the unsaved download root survived the refresh",
  );
  assertNoForbiddenText();
});

test("a late preview cannot enable applying a changed settings document", async () => {
  const slow = deferred<Response>();
  const previewed: unknown[] = [];
  const applied: unknown[] = [];
  const preview = { dryRun: true, added: [], changed: ["logs.level"], unchanged: [], applied: [] };
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/settings/apply?dryRun=true") {
      previewed.push(call.body);
      return previewed.length === 1 ? slow.promise : json(preview);
    }
    if (call.url === "/api/settings/apply") {
      applied.push(call.body);
      return json({ ...preview, dryRun: false, applied: ["logs.level"] });
    }
    return null;
  }));
  render(<SetupPage />);
  fireEvent.click(screen.getByRole("button", { name: "Import settings" }));
  const textarea = screen.getByLabelText(/Settings JSON/);
  const first = { format: "freebootarr.settings", version: 1, settings: { "logs.level": "debug" } };
  const second = { ...first, settings: { "logs.level": "warn" } };
  fireEvent.change(textarea, { target: { value: JSON.stringify(first) } });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await screen.findByRole("button", { name: "Checking…" });
  fireEvent.change(textarea, { target: { value: JSON.stringify(second) } });
  slow.resolve(json(preview));
  const previewAgain = await screen.findByRole("button", { name: "Preview" });
  const apply = screen.getByRole<HTMLButtonElement>("button", { name: "Apply these settings" });
  assert.equal(apply.disabled, true);
  assert.equal(screen.queryByText(/1 changed/), null);
  fireEvent.click(apply);
  assert.deepEqual(applied, []);
  fireEvent.click(previewAgain);
  await waitFor(() => assert.equal(apply.disabled, false));
  fireEvent.click(apply);
  await screen.findByText("Applied 1 setting.");
  assert.deepEqual(previewed, [first, second]);
  assert.deepEqual(applied, [second]);
});

function arrImportAnswer(): Record<string, unknown> {
  return {
    dryRun: true,
    app: {
      kind: "sonarr",
      appName: "Sonarr",
      version: "4.0.14",
      instanceName: "Sonarr",
      address: "http://sonarr.lan:8989",
      apiRoot: "/api/v3",
      keySource: "pasted",
    },
    plan: {
      roots: [
        {
          key: "media.tv.library_root",
          mediaType: "tv",
          from: "/tv",
          to: "/media/tv",
          exists: true,
          match: "basename",
          current: "",
          action: "set",
        },
      ],
      mediaTypes: [
        { key: "media.tv.enabled", mediaType: "tv", value: true, current: true, action: "keep" },
      ],
      clients: [
        {
          key: "sonarr:downloadClient:1",
          providerId: "qbittorrent-fixture",
          name: "qBittorrent",
          implementation: "qbittorrent",
          from: "QBittorrent",
          settings: { baseUrl: "http://qbt.lan:8080" },
          needs: [],
          action: "create",
          reason: null,
        },
      ],
      indexers: [
        {
          key: "sonarr:indexer:3",
          providerId: "torznab-tracker",
          name: "Tracker",
          implementation: "torznab",
          definitionId: null,
          from: "Torznab",
          protocol: "torrent",
          privacy: null,
          baseUrl: "https://tracker.example/api",
          needs: ["apiKey"],
          viaProwlarr: false,
          action: "create-disabled",
          reason: null,
        },
      ],
      pathMappings: [],
      needs: [
        {
          what: "Tracker API key",
          itemKey: "sonarr:indexer:3",
          field: "apiKey",
          kind: "secret",
        },
      ],
      skipped: [
        { what: "quality profiles", from: "Sonarr", why: "no target in this import" },
      ],
      warnings: [],
    },
    result: null,
  };
}

test("a manager the catalogue can import opens the same panel as a scan hit", async () => {
  let previewBody: unknown = null;
  stub = installFetch(handlerFor((call) => {
    if (call.url === "/api/setup/import/arr" && call.method === "POST") {
      previewBody = call.body;
      return json(arrImportAnswer());
    }
    if (call.url === "/api/setup/discoverable" && call.method === "GET") {
      // Two importable managers, because one panel at a time is the point.
      return json({
        apps: [
          { id: "sonarr", label: "Sonarr", kind: "manager", addable: true, addRoute: "/api/setup/import/arr" },
          { id: "radarr", label: "Radarr", kind: "manager", addable: true, addRoute: "/api/setup/import/arr" },
          { id: "seerr", label: "Seerr", kind: "manager", addable: false, addRoute: null },
        ],
        count: 3,
      });
    }
    return null;
  }));

  render(<SetupPage />);
  fireEvent.click(stepButton(/^Discovery/));
  fireEvent.click(await screen.findByRole("button", { name: /I know what I run/ }));

  const sonarr = (await screen.findByRole<HTMLInputElement>("checkbox", { name: "Sonarr" }));
  assert.equal(sonarr.disabled, false, "an importable manager is not a disabled checkbox");
  fireEvent.click(sonarr);

  // A manager row carries no address of its own: the panel is the one place an
  // address is typed, and it is the same panel a scan hit opens. The button names
  // the manager, because four unlabelled "Import settings" buttons gave no clue
  // which app the panel belonged to.
  const importButton = screen.getByRole("button", { name: "Import from Sonarr" });
  fireEvent.click(importButton);

  const panel = await screen.findByRole("region", { name: "Import settings from Sonarr" });
  assert.ok(
    importButton.closest(".toolbar")?.parentElement?.contains(panel),
    "the panel opens under the row that asked for it, not above the picker",
  );
  assert.ok(screen.getByRole("button", { name: "Hide Sonarr import" }), "the click is reversible");
  fireEvent.change(within(panel).getByLabelText("Sonarr import address"), {
    target: { value: "sonarr.lan" },
  });
  fireEvent.change(within(panel).getByLabelText("Sonarr import address port"), {
    target: { value: "8989" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
  await waitFor(() => assert.ok(previewBody !== null));
  await screen.findAllByText(/will be created/);
  assert.match(document.body.textContent ?? "", /Tracker API key/);
  assert.match(document.body.textContent ?? "", /quality profiles/);

  const body = previewBody as { kind: string; baseUrl: string; dryRun: boolean };
  assert.equal(body.kind, "sonarr");
  assert.equal(body.baseUrl, "http://sonarr.lan:8989");
  assert.equal(body.dryRun, true);

  // A preview belongs to the address it was read from: editing it must not
  // leave Apply pointed at an app nobody previewed.
  assert.ok(within(panel).getByRole("button", { name: "Apply import" }));
  fireEvent.change(within(panel).getByLabelText("Sonarr import address"), {
    target: { value: "other.lan" },
  });
  assert.equal(
    within(panel).queryByRole("button", { name: "Apply import" }),
    null,
    "a stale preview offers no Apply",
  );

  const seerr = screen.getByRole<HTMLInputElement>("checkbox", { name: "Seerr" });
  assert.equal(seerr.disabled, true, "a manager with no import adapter stays disabled");

  // Two managers, one panel: each button names its own app, and opening one
  // closes the other rather than stacking a second form.
  const radarr = screen.getByRole<HTMLInputElement>("checkbox", { name: "Radarr" });
  fireEvent.click(radarr);
  fireEvent.click(screen.getByRole("button", { name: "Import from Radarr" }));
  assert.ok(screen.getByRole("region", { name: "Import settings from Radarr" }));
  assert.equal(
    screen.queryByRole("region", { name: "Import settings from Sonarr" }),
    null,
    "one import at a time",
  );

  // A panel belongs to a ticked row: unticking the manager closes its panel.
  fireEvent.click(radarr);
  assert.equal(screen.queryByRole("region", { name: "Import settings from Radarr" }), null);
});

test("the sites step explains the built-in search service before the form", async () => {
  stub = installFetch(
    handlerFor((call) =>
      call.url === "/api/setup" && call.method === "GET"
        ? json(
            setupBody({
              search: { enabled: 3, direct: 2, generic: 1, unavailable: 1 },
            }),
          )
        : null,
    ),
  );
  render(<SetupPage />);
  fireEvent.click(stepButton(/^Sites/));

  const form = await screen.findByRole("heading", { name: "Add your first site" });
  const card = screen.getByTestId("setup-search-service");
  assert.ok(
    // 4 is DOCUMENT_POSITION_FOLLOWING; the bound `Node` global loses its statics.
    card.compareDocumentPosition(form) & 4,
    "the service card comes before the site form",
  );
  assert.ok(within(card).getByRole("heading", { name: "Built-in search service" }));
  assert.match(
    within(card).getByText(/The sites below feed one service inside Freebootarr/).textContent ?? "",
    /No Prowlarr or Jackett is required\.$/,
  );

  const counts = within(card).getByTestId("setup-search-counts").textContent ?? "";
  assert.match(counts, /3 enabled sites/);
  assert.match(counts, /2 direct site rows/);
  assert.match(counts, /1 generic endpoint/);
  assert.match(counts, /1 unavailable row/);
  assert.match(
    within(card).getByRole("status", { name: "Search service warnings" }).textContent ?? "",
    /one configured row uses a generic Torznab\/Newznab endpoint.*stopping that app stops it/i,
  );
  assertNoForbiddenText();
});

test("the sites card shows no counts while the checks are still loading", async () => {
  const status = deferred<Response>();
  stub = installFetch(handlerFor((call) => (call.url === "/api/setup" ? status.promise : null)));
  render(<SetupPage />);
  fireEvent.click(stepButton(/^Sites/));

  const card = await screen.findByTestId("setup-search-service");
  assert.match(card.textContent ?? "", /No Prowlarr or Jackett is required/);
  assert.equal(within(card).queryByTestId("setup-search-counts"), null);
  assert.ok(within(card).getByRole("status"));

  status.resolve(json(setupBody()));
  await within(card).findByTestId("setup-search-counts");
  assert.match(within(card).getByTestId("setup-search-counts").textContent ?? "", /0 enabled sites/);
  assertNoForbiddenText();
});

test("the sites step is the form and a skip hint, with no import card", async () => {
  stub = installFetch(handlerFor(() => null));
  render(<SetupPage />);
  fireEvent.click(stepButton(/^Sites/));

  assert.ok(
    await screen.findByRole("heading", { name: "Add your first site" }),
    "the form is the first card",
  );
  assert.equal(screen.queryByRole("heading", { name: "Your sites" }), null, "no empty list card");
  assert.equal(screen.queryByText("No sites yet"), null);
  assert.equal(
    screen.queryByRole("heading", { name: "Or import the indexers an app already holds" }),
    null,
    "importing lives in step 1, not here",
  );
  assert.match(
    document.body.textContent ?? "",
    /You can skip this and add one later in Settings → Connections → Indexers/,
    "the step says it can be skipped",
  );
  assertNoForbiddenText();
});
