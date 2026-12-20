import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DiscoveryCard } from "../components/setup/DiscoveryCard";
import { uniqueProviderId } from "../components/controls";
import type { MediaType } from "../lib/types";
import {
  assertNoForbiddenText,
  deferred,
  installFetch,
  json,
  overviewFixture,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const CONFIRMED = {
  host: "192.168.1.50",
  port: 8096,
  app: "jellyfin",
  label: "Jellyfin",
  kind: "media-server",
  evidence: [
    { app: "jellyfin", seen: "port 8096 answered" },
    { app: "jellyfin", seen: "/System/Info/Public named Jellyfin 10.9.1" },
  ],
  confidence: "confirmed",
};

const POSSIBLE = {
  host: "192.168.1.50",
  port: 8080,
  app: "qbittorrent",
  label: "qBittorrent",
  kind: "download-client",
  evidence: [{ app: "qbittorrent", seen: "port 8080 answered" }],
  confidence: "possible",
};

interface LibrariesRoute {
  (call: { url: string; method: string; body?: unknown }): Response;
}

/**
 * The routes a scan result can lead to. A test names only the ones it expects,
 * so an unexpected create or test call fails loudly instead of passing silently.
 */
interface ExtraRoutes {
  network?: () => Response;
  networkDetect?: () => Response;
  implementations?: () => Response;
  mediaServers?: () => Response;
  providers?: () => Response;
  createProvider?: (call: { url: string; method: string; body?: unknown }) => Response;
  testProvider?: (call: { url: string; method: string; body?: unknown }) => Response;
  createIntegration?: (call: { url: string; method: string; body?: unknown }) => Response;
  testIntegration?: (call: { url: string; method: string; body?: unknown }) => Response;
}

/** The old behaviour: nothing to suggest, so the field opens empty. */
const NO_NETWORK_ADVICE = {
  target: null,
  source: null,
  useful: false,
  detail: null,
  candidates: [],
  commonTargets: [],
};

/** What the route says when the page was opened on a LAN address. */
const NETWORK_FROM_PAGE = {
  target: "192.168.1.0/24",
  source: "opened-on",
  useful: true,
  detail: "You opened this page on 192.168.1.0/24, so that is your network.",
  candidates: [
    {
      target: "192.168.1.0/24",
      source: "opened-on",
      detail: "You opened this page on 192.168.1.0/24, so that is your network.",
      useful: true,
    },
  ],
  commonTargets: [
    { target: "192.168.1.0/24", label: "most home routers" },
    { target: "192.168.178.0/24", label: "AVM FRITZ!Box" },
  ],
};

/** What it says inside a bridge container: a real range, but our own. */
const NETWORK_FROM_CONTAINER = {
  target: "172.17.0.0/24",
  source: "opened-on",
  useful: false,
  detail:
    "You opened this on 172.17.0.0/24, which is Docker's own network — the only device on it is this server.",
  candidates: [
    {
      target: "172.17.0.0/24",
      source: "opened-on",
      detail:
        "You opened this on 172.17.0.0/24, which is Docker's own network — the only device on it is this server.",
      useful: false,
    },
  ],
  commonTargets: [
    { target: "192.168.1.0/24", label: "most home routers" },
    { target: "192.168.0.0/24", label: "D-Link, Netgear, many ISP routers" },
  ],
};

/** What the router check says when 192.168.1.1 answered. */
const ROUTER_FOUND = {
  probed: ["192.168.1.1:80"],
  answers: [
    { host: "192.168.1.1", port: 80, via: "open", label: "most home routers" },
  ],
  gateway: {
    host: "192.168.1.1",
    port: 80,
    via: "open",
    label: "most home routers",
  },
  target: "192.168.1.0/24",
  source: "gateway",
  useful: true,
  detail:
    "192.168.1.1:80 answered, so your devices are on 192.168.1.0/24.",
  summary: "Found 192.168.1.0/24 through your router at 192.168.1.1.",
  candidates: [
    {
      target: "192.168.1.0/24",
      source: "gateway",
      detail: "192.168.1.1:80 answered, so your devices are on 192.168.1.0/24.",
      useful: true,
    },
  ],
  commonTargets: [
    { target: "192.168.1.0/24", label: "most home routers" },
    { target: "192.168.0.0/24", label: "D-Link, Netgear, many ISP routers" },
  ],
  durationMs: 12,
};

/** What it says when no known router address answered. */
const ROUTER_SILENT = {
  probed: ["192.168.1.1:80", "192.168.1.1:443", "192.168.0.1:80", "192.168.0.1:443"],
  answers: [],
  gateway: null,
  target: null,
  source: null,
  useful: false,
  detail: null,
  summary: "No router answered at the usual addresses. Pick a common network or type yours.",
  candidates: [],
  commonTargets: [
    { target: "192.168.1.0/24", label: "most home routers" },
    { target: "192.168.0.0/24", label: "D-Link, Netgear, many ISP routers" },
  ],
  durationMs: 1500,
};
/**
 * The catalogue as `/api/setup/discoverable` derives it: an app per identity the
 * probes can name, with `addable` following the adapters that exist. Kodi is
 * listed with `addable: false`; the four *arr managers are importable.
 */
const DISCOVERABLE = {
  apps: [
    { id: "jellyfin", label: "Jellyfin", kind: "media-server", addable: true, addRoute: "/api/integrations" },
    { id: "emby", label: "Emby", kind: "media-server", addable: true, addRoute: "/api/integrations" },
    { id: "plex", label: "Plex", kind: "media-server", addable: true, addRoute: "/api/integrations" },
    { id: "kodi", label: "Kodi", kind: "media-server", addable: false, addRoute: null },
    { id: "qbittorrent", label: "qBittorrent", kind: "download-client", addable: true, addRoute: "/api/providers" },
    { id: "sabnzbd", label: "SABnzbd", kind: "download-client", addable: true, addRoute: "/api/providers" },
    { id: "sonarr", label: "Sonarr", kind: "manager", addable: true, addRoute: "/api/setup/import/arr" },
  ],
  count: 7,
};

/**
 * What `/api/integrations/implementations` publishes. Jellyfin is available;
 * Kodi is honest about its missing transport. Emby and Plex descriptors arrive
 * with their adapters, so the Emby case below can only assert the refusal.
 */
const MEDIA_SERVER_IMPLEMENTATIONS = {
  implementations: [
    {
      id: "jellyfin",
      label: "Jellyfin",
      available: true,
      unavailableReason: null,
      secretLabel: "api-key",
      settings: [
        {
          field: "baseUrl",
          label: "Base URL",
          kind: "url",
          required: true,
          help: "Absolute http or https URL.",
        },
      ],
      secrets: [
        {
          field: "apiKey",
          label: "API key",
          required: true,
          help: "Created in the server's dashboard.",
        },
      ],
      defaults: { baseUrl: "http://127.0.0.1:8096" },
      capabilities: {
        search: true,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: true,
      },
    },
    {
      id: "emby",
      label: "Emby",
      available: true,
      unavailableReason: null,
      secretLabel: "api-key",
      settings: [
        {
          field: "baseUrl",
          label: "Base URL",
          kind: "url",
          required: true,
          help: "Absolute http or https URL.",
        },
      ],
      secrets: [
        {
          field: "apiKey",
          label: "API key",
          required: true,
          help: "Created in the server's dashboard.",
        },
      ],
      defaults: { baseUrl: "http://127.0.0.1:8096" },
      capabilities: {
        search: true,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: true,
      },
    },
    {
      id: "plex",
      label: "Plex",
      available: true,
      unavailableReason: null,
      secretLabel: "plex-token",
      settings: [
        {
          field: "baseUrl",
          label: "Base URL",
          kind: "url",
          required: true,
          help: "Absolute http or https URL.",
        },
      ],
      secrets: [
        {
          field: "apiKey",
          label: "Plex token",
          required: true,
          help: "Sent as a header, never a URL.",
        },
      ],
      defaults: { baseUrl: "http://127.0.0.1:32400" },
      capabilities: {
        search: true,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: true,
      },
    },
    {
      id: "kodi",
      label: "Kodi",
      available: false,
      unavailableReason: "transport-not-supported",
      secretLabel: "password",
      settings: [
        {
          field: "baseUrl",
          label: "Base URL",
          kind: "url",
          required: true,
          help: "Absolute http or https URL.",
        },
      ],
      secrets: [
        {
          field: "apiKey",
          label: "Password",
          required: true,
          help: "The web server's own password.",
        },
      ],
      defaults: { baseUrl: "http://127.0.0.1:8080" },
      capabilities: {
        search: false,
        item: true,
        recentlyAdded: true,
        refresh: true,
        libraries: false,
      },
    },
  ],
};

function handler(
  report: Record<string, unknown>,
  calls: { url: string; body: unknown }[] = [],
  libraries: LibrariesRoute | null = null,
  extra: ExtraRoutes | null = null,
) {
  return (call: { url: string; method: string; body?: unknown }): Response => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/setup/network" && call.method === "GET") {
      // Advice, not a requirement: absent an answer the field is empty, as before.
      return extra?.network === undefined ? json(NO_NETWORK_ADVICE) : extra.network();
    }
    if (call.url === "/api/setup/network/detect" && call.method === "POST") {
      if (extra?.networkDetect === undefined) {
        throw new Error("this test did not answer the router check");
      }
      calls.push({ url: call.url, body: call.body });
      return extra.networkDetect();
    }
    if (call.url === "/api/setup/discoverable" && call.method === "GET") {
      return json(DISCOVERABLE);
    }
    if (call.url === "/api/integrations/implementations" && call.method === "GET") {
      return extra?.mediaServers === undefined
        ? json(MEDIA_SERVER_IMPLEMENTATIONS)
        : extra.mediaServers();
    }
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      calls.push({ url: call.url, body: call.body });
      return json(report);
    }
    if (call.url === "/api/setup/libraries" && call.method === "POST") {
      if (libraries === null) throw new Error("this test did not answer /api/setup/libraries");
      return libraries(call);
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      // The real route answers with the keys it actually changed, which is what
      // the panel reports; echoing the body keeps the fixture honest.
      const updates = (call.body as { updates?: { key: string }[] }).updates ?? [];
      return json({ changed: updates.map((update) => update.key) });
    }
    if (call.url === "/api/providers/implementations?kind=download-client" && call.method === "GET") {
      if (extra?.implementations === undefined) {
        throw new Error("this test did not answer the adapter catalogue");
      }
      return extra.implementations();
    }
    if (call.url === "/api/providers?includeArchived=true" && call.method === "GET") {
      if (extra?.providers === undefined) {
        throw new Error("this test did not answer the provider list");
      }
      return extra.providers();
    }
    if (call.url === "/api/providers" && call.method === "POST") {
      if (extra?.createProvider === undefined) {
        throw new Error("this test did not expect a provider create");
      }
      return extra.createProvider(call);
    }
    if (/^\/api\/providers\/[^/]+\/test$/.test(call.url) && call.method === "POST") {
      if (extra?.testProvider === undefined) {
        throw new Error("this test did not expect a provider test");
      }
      return extra.testProvider(call);
    }
    if (call.url === "/api/integrations" && call.method === "POST") {
      if (extra?.createIntegration === undefined) {
        throw new Error("this test did not expect an integration create");
      }
      return extra.createIntegration(call);
    }
    if (/^\/api\/integrations\/[^/]+\/test$/.test(call.url) && call.method === "POST") {
      if (extra?.testIntegration === undefined) {
        throw new Error("this test did not expect an integration test");
      }
      return extra.testIntegration(call);
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

/** One server's libraries, shaped exactly like `POST /api/setup/libraries`. */
const LIBRARIES = {
  app: "jellyfin",
  libraries: [
    {
      name: "Music",
      collectionType: "music",
      mediaType: "music",
      locations: ["/media/music"],
      id: "lib-music",
    },
    {
      name: "Films",
      collectionType: "movies",
      mediaType: "movie",
      locations: ["/media/films"],
      id: "lib-films",
    },
    {
      name: "Shows",
      collectionType: "tvshows",
      mediaType: "tv",
      locations: ["/media/tv", "/media/tv-old"],
      id: "lib-tv",
    },
    { name: "Home videos", collectionType: "", mediaType: null, locations: [], id: "lib-home" },
  ],
  suggestions: [
    { key: "media.music.library_root", mediaType: "music", path: "/media/music", library: "Music" },
    { key: "media.movie.library_root", mediaType: "movie", path: "/media/films", library: "Films" },
  ],
  hint: null,
};

const SCAN_WITH_CONFIRMED = {
  hosts: ["192.168.1.50"],
  ports: [8096],
  candidates: [CONFIRMED],
  probes: 20,
  durationMs: 900,
  hint: null,
};

function addressInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>("Address");
}

/** The table row for one service, so label and address are checked together. */
function findingRow(service: string): HTMLElement {
  const cell = screen.getByText(service, { selector: ".scan-service-label" });
  const row = cell.closest("tr");
  assert.ok(row, `no results row for ${service}`);
  return row;
}

/** The prefix is a menu only when the mode offers a choice. */
function prefixText(): string {
  const fixed = document.querySelector("[data-ipv4-prefix]");
  if (fixed !== null) return fixed.textContent?.trim() ?? "";
  return `/${(screen.getByLabelText<HTMLSelectElement>("Prefix")).value}`;
}

async function scan(): Promise<void> {
  fireEvent.change(addressInput(), {
    target: { value: "192.168.1.50" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));
}

/** Open the one media-server action and save the integration with a key. */
async function addJellyfin(apiKey = "jellyfin-key"): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Add Jellyfin" }));
  const key = (await screen.findByLabelText<HTMLInputElement>(/API key/));
  assert.equal(key.type, "password");
  fireEvent.change(key, { target: { value: apiKey } });
  fireEvent.click(screen.getByRole("button", { name: "Add integration" }));
  await screen.findByText("Jellyfin was added and answers.");
}

test("one scan button is always ready, and the sentence says what it does", async () => {
  stub = installFetch(handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }));
  render(<DiscoveryCard />);

  assert.equal(
    screen.queryByRole("checkbox", { name: "Consent to probing the range" }),
    null,
    "the click is the consent; a checkbox would only add a step",
  );
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Scan my network" });
  assert.equal(button.disabled, false, "an empty field is a starting point: the router is asked first");
  const text = document.body.textContent ?? "";
  assert.match(text, /Autodetecting your network and the apps on it/, "the sentence says what it does");
  assertNoForbiddenText();
});

test("the scan field opens with the range the server derived", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      network: () => json(NETWORK_FROM_PAGE),
    }),
  );
  render(<DiscoveryCard />);

  const field = addressInput();
  await waitFor(() => assert.equal(field.value, "192.168.1.0"));
  assert.equal(prefixText(), "/24");
  assert.equal(
    (screen.getByRole<HTMLButtonElement>("button", { name: "Scan my network" })).disabled,
    false,
    "the scan needs no checkbox; the sentence above it is the notice",
  );
  assert.equal(
    stub.calls.filter((call) => call.url === "/api/setup/network").length,
    1,
    "the advice is read once on mount",
  );
  assert.equal(
    stub.calls.filter((call) => call.url === "/api/setup/scan").length,
    0,
    "nothing is scanned on mount",
  );
  assertNoForbiddenText();
});

test("a range typed before the advice arrives is never overwritten", async () => {
  const answer = deferred<Response>();
  stub = installFetch((call) => {
    if (call.url === "/api/setup/network" && call.method === "GET") return answer.promise;
    return handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null })(
      call,
    );
  });
  render(<DiscoveryCard />);

  const field = addressInput();
  fireEvent.change(field, { target: { value: "10.0.0.0/24" } });

  answer.resolve(json(NETWORK_FROM_PAGE));
  // The picker only exists once the advice has landed, so this waits for the
  // response without waiting for the sentence that no longer applies.
  await screen.findByLabelText("Common home networks");
  assert.equal(field.value, "10.0.0.0", "the typed range wins over the suggestion");
  assert.equal(prefixText(), "/24");
  assertNoForbiddenText();
});

test("a container range is pre-filled with the warning visible and the button still usable", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      network: () => json(NETWORK_FROM_CONTAINER),
    }),
  );
  render(<DiscoveryCard />);

  const field = addressInput();
  await waitFor(() => assert.equal(field.value, "172.17.0.0"));
  assert.equal(prefixText(), "/24");
  const text = document.body.textContent ?? "";
  assert.match(text, /own container network/, "the warning says why the range is this one");
  assert.match(text, /Pick a common network/, "the fix is stated, not implied");

  assert.equal(
    (screen.getByRole<HTMLButtonElement>("button", { name: "Scan my network" })).disabled,
    false,
    "the warning is not a refusal: the scan can still run",
  );
  assertNoForbiddenText();
});

test("typing over the container range removes its warning", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      network: () => json(NETWORK_FROM_CONTAINER),
    }),
  );
  render(<DiscoveryCard />);

  const field = addressInput();
  await waitFor(() => assert.equal(field.value, "172.17.0.0"));
  assert.equal(prefixText(), "/24");
  assert.match(document.body.textContent ?? "", /own container network/);

  fireEvent.change(field, { target: { value: "192.168.1.0/24" } });

  assert.equal(field.value, "192.168.1.0");
  assert.equal(prefixText(), "/24");
  assert.doesNotMatch(
    document.body.textContent ?? "",
    /own container network/,
    "the warning belongs to the range it was about, not to the field",
  );
  assert.doesNotMatch(
    document.body.textContent ?? "",
    /Docker's own network/,
    "the passive source sentence goes with it",
  );
  assertNoForbiddenText();
});

test("no advice leaves the field empty, with the placeholder and a ready button", async () => {
  const answer = deferred<Response>();
  stub = installFetch((call) => {
    if (call.url === "/api/setup/network" && call.method === "GET") return answer.promise;
    return handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null })(
      call,
    );
  });
  render(<DiscoveryCard />);

  const field = addressInput();
  answer.resolve(json(NO_NETWORK_ADVICE));
  await answer.promise;
  await waitFor(() => assert.equal(field.value, ""));
  assert.equal(field.placeholder, "192.168.1.0");
  assert.equal(prefixText(), "/24", "the network mask is always offered");
  assert.equal(
    (screen.getByRole<HTMLButtonElement>("button", { name: "Scan my network" })).disabled,
    false,
    "an empty field still has a job to do: ask the router",
  );
  assert.doesNotMatch(document.body.textContent ?? "", /Docker's own network/);
  assertNoForbiddenText();
});

test("a common home network can be picked, and fills the field", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      network: () => json(NETWORK_FROM_CONTAINER),
    }),
  );
  render(<DiscoveryCard />);

  const field = addressInput();
  await waitFor(() => assert.equal(field.value, "172.17.0.0"));
  assert.equal(prefixText(), "/24");

  const picker = (await screen.findByLabelText<HTMLSelectElement>("Common home networks"));
  fireEvent.change(picker, { target: { value: "192.168.0.0/24" } });

  assert.equal(field.value, "192.168.0.0", "the pick fills the field the scan reads");
  assert.equal(prefixText(), "/24");
  assert.equal(picker.value, "192.168.0.0/24", "the picker shows the chosen range");
  assertNoForbiddenText();
});

test("one click scans every network the router check found", async () => {
  const multi = {
    ...ROUTER_FOUND,
    targets: [
      { target: "192.168.1.0/24", source: "gateway", detail: "192.168.1.1 answered." },
      { target: "10.0.0.0/24", source: "gateway", detail: "10.0.0.1 answered." },
    ],
    summary: "Found 2 networks (192.168.1.0/24, 10.0.0.0/24); 192.168.1.1 answered.",
  };
  stub = installFetch(
    handler(
      {
        hosts: ["192.168.1.50"],
        ports: [8096],
        candidates: [CONFIRMED],
        probes: 20,
        durationMs: 900,
        hint: null,
      },
      [],
      null,
      {
        network: () => json(NO_NETWORK_ADVICE),
        networkDetect: () => json(multi),
      },
    ),
  );
  render(<DiscoveryCard />);

  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText("Confirmed — two independent signals:");
  const scanAt = stub.calls.findIndex((call) => call.url === "/api/setup/scan");
  assert.ok(scanAt >= 0);
  assert.deepEqual(stub.calls[scanAt]?.body, {
    targets: ["192.168.1.0/24", "10.0.0.0/24"],
    consent: true,
    includeStorage: true,
    persist: true,
  });
  assert.match(
    document.body.textContent ?? "",
    /Found 2 networks/,
    "the card says how many networks one click scanned",
  );
  assertNoForbiddenText();
});

test("one click asks the router first, then scans the range it names", async () => {
  stub = installFetch(
    handler(
      {
        hosts: ["192.168.1.50"],
        ports: [8096],
        candidates: [CONFIRMED],
        probes: 20,
        durationMs: 900,
        hint: null,
      },
      [],
      null,
      {
        network: () => json(NO_NETWORK_ADVICE),
        networkDetect: () => json(ROUTER_FOUND),
      },
    ),
  );
  render(<DiscoveryCard />);

  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText("Confirmed — two independent signals:");
  const field = addressInput();
  assert.equal(field.value, "192.168.1.0", "the found range is what was scanned");
  assert.equal(prefixText(), "/24");
  assert.match(
    document.body.textContent ?? "",
    /Found 192\.168\.1\.0\/24 through your router at 192\.168\.1\.1/,
    "the result says which address answered",
  );

  const detectAt = stub.calls.findIndex((call) => call.url === "/api/setup/network/detect");
  const scanAt = stub.calls.findIndex((call) => call.url === "/api/setup/scan");
  assert.ok(detectAt >= 0, "the router was asked");
  assert.ok(scanAt > detectAt, "the sweep follows the router answer, it does not race it");
  assert.deepEqual(stub.calls[detectAt]?.body, { consent: true });
  assert.deepEqual(stub.calls[scanAt]?.body, {
    target: "192.168.1.0/24",
    consent: true,
    includeStorage: true,
    persist: true,
  });
  assertNoForbiddenText();
});

test("a range someone typed is scanned as it stands, without asking the router", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      network: () => json(NO_NETWORK_ADVICE),
      networkDetect: () => json(ROUTER_FOUND),
    }),
  );
  render(<DiscoveryCard />);

  const field = addressInput();
  fireEvent.change(field, { target: { value: "10.0.0.0/24" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await waitFor(() =>
    assert.ok(stub?.calls.some((call) => call.url === "/api/setup/scan"), "the scan ran"),
  );
  assert.equal(
    stub.calls.some((call) => call.url === "/api/setup/network/detect"),
    false,
    "a typed range is a decision, not a guess to second-guess",
  );
  const scanCall = stub.calls.find((call) => call.url === "/api/setup/scan");
  assert.deepEqual(scanCall?.body, { target: "10.0.0.0/24", consent: true, includeStorage: true, persist: true });
  assertNoForbiddenText();
});

test("a streamed scan shows progress and findings while it runs", async () => {
  const candidate = {
    host: "192.168.1.50",
    port: 8096,
    app: "jellyfin",
    label: "Jellyfin",
    kind: "media-server" as const,
    evidence: [
      { app: "jellyfin", seen: "port 8096 answered" },
      { app: "jellyfin", seen: "Jellyfin Server" },
    ],
    confidence: "confirmed" as const,
  };
  const report = {
    hosts: ["192.168.1.50"],
    ports: [8096],
    candidates: [candidate],
    probes: 16,
    durationMs: 1_200,
    hint: null,
  };
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const first = [
        {
          type: "started",
          target: "192.168.1.0/24",
          hosts: 254,
          ports: 16,
          concurrency: 8,
          timeoutMs: 1_500,
        },
        {
          type: "probing",
          host: "192.168.1.1",
          port: 8080,
          done: 0,
          total: 254,
        },
        {
          type: "progress",
          done: 42,
          total: 254,
          host: "192.168.1.42",
          found: 1,
          candidates: [candidate],
        },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join("");
      // Split mid-line on purpose: the reader must buffer a partial frame.
      controller.enqueue(encoder.encode(first.slice(0, 23)));
      controller.enqueue(encoder.encode(first.slice(23)));
      void gate.then(() => {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: "report", report })}\n`));
        controller.close();
      });
    },
  });
  stub = installFetch((call) => {
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }
    return handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null })(call);
  });
  render(<DiscoveryCard />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.0/24" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText(/42 \/ 254 hosts/);
  assert.match(document.body.textContent ?? "", /254 hosts × 16 ports · connect · 8 in flight/);
  assert.match(document.body.textContent ?? "", /Checking 192\.168\.1\.1:8080/);
  assert.match(document.body.textContent ?? "", /Checked 192\.168\.1\.42/);
  const row = findingRow("Jellyfin");
  assert.match(row.textContent ?? "", /192\.168\.1\.50:8096/);
  const icon = row.querySelector<HTMLImageElement>("img.service-icon");
  assert.equal(
    icon?.getAttribute("src"),
    "http://192.168.1.50:8096/favicon.ico",
    "a known service without a bundled icon falls back to its own favicon",
  );
  const external = screen.getByRole("link", {
    name: "Open Jellyfin at 192.168.1.50:8096 in a new tab",
  });
  assert.equal(external.getAttribute("href"), "http://192.168.1.50:8096/");
  assert.equal(external.getAttribute("target"), "_blank");
  assert.equal(external.textContent?.trim(), "↗", "the arrow is the whole visible label");
  const bar = document.querySelector("[data-scan-progress] progress") as HTMLProgressElement;
  assert.equal(bar.value, 42);
  assert.equal(bar.max, 254);

  // The finding is actionable while the sweep is still running: the media
  // server adapter catalogue arrives from the same page, and the one Add action
  // opens the save panel with the host and port already in it.
  const add = await screen.findByRole("button", { name: "Add Jellyfin" });
  fireEvent.click(add);
  const host = screen.getByLabelText<HTMLInputElement>("Base URL");
  assert.equal(host.value, "192.168.1.50");
  assert.equal(screen.getByLabelText("Base URL port").value, "8096");

  release();
  await screen.findByText("Confirmed — two independent signals:");
  await waitFor(() => assert.equal(document.querySelector("[data-scan-progress]"), null));
  assertNoForbiddenText();
});

test("a silent router does not scan this server's own container network", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      network: () => json(NETWORK_FROM_CONTAINER),
      networkDetect: () => json(ROUTER_SILENT),
    }),
  );
  render(<DiscoveryCard />);

  const field = addressInput();
  await waitFor(() => assert.equal(field.value, "172.17.0.0"));
  assert.equal(prefixText(), "/24");
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText(/No router answered at the usual addresses/);
  assert.equal(
    stub.calls.some((call) => call.url === "/api/setup/scan"),
    false,
    "sweeping the container's own /24 would find the server and nothing else",
  );
  assert.ok(screen.getByLabelText("Common home networks"), "the shortlist is still there");
  assert.match(document.body.textContent ?? "", /Pick a common network or type yours/);
  assertNoForbiddenText();
});

test("a confirmed and a possible candidate are shown differently, and consent is sent", async () => {
  const calls: { url: string; body: unknown }[] = [];
  stub = installFetch(
    handler(
      {
        hosts: ["192.168.1.50"],
        ports: [8096, 8080],
        candidates: [CONFIRMED, POSSIBLE],
        probes: 20,
        durationMs: 900,
        hint: null,
      },
      calls,
      null,
      {
        implementations: () => json({ implementations: [QBT_IMPLEMENTATION] }),
        providers: () => json({ providers: [], count: 0 }),
      },
    ),
  );
  render(<DiscoveryCard />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.50" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText("Confirmed — two independent signals:");
  // The body carries consent explicitly: the route refuses without it.
  assert.deepEqual(calls[0]?.body, { target: "192.168.1.0/24", consent: true, includeStorage: true, persist: true });

  assert.match(document.body.textContent ?? "", /Jellyfin/);
  assert.match(document.body.textContent ?? "", /named Jellyfin 10\.9\.1/);
  assert.match(document.body.textContent ?? "", /Possible — one signal only/);
  const possibleRow = findingRow("qBittorrent");
  assert.match(possibleRow.textContent ?? "", /Possible/, "the status pill is the verdict");
  assert.doesNotMatch(
    document.body.textContent ?? "",
    /shares the port|could be qBittorrent/,
    "the confidence is a pill, not a sentence repeated on every row",
  );
  assert.ok(
    await screen.findByRole("button", { name: "Add qBittorrent" }),
    "a possible candidate can still be opened to test its own key",
  );
  assertNoForbiddenText();
});

test("nothing found explains the two reasons and how to fix the fixable one", async () => {
  stub = installFetch(
    handler({
      hosts: ["192.168.1.50"],
      ports: [8096, 8080],
      candidates: [],
      probes: 20,
      durationMs: 900,
      hint: "nothing answered.",
    }),
  );
  render(<DiscoveryCard />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.50" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText(/Nothing answered on 1 host/);
  const body = document.body.textContent ?? "";
  assert.match(body, /not running the service at all/);
  assert.match(body, /firewall between this container and it/);
  assert.match(body, /network_mode: host/, "the fixable reason names the actual fix");
  assertNoForbiddenText();
});

test("a router that answers on 8080 is one unnamed port, never three services", async () => {
  stub = installFetch(
    handler({
      hosts: ["192.168.77.1"],
      ports: [8080, 8096],
      candidates: [],
      answers: [{ host: "192.168.77.1", port: 8080, status: 400 }],
      probes: 32,
      durationMs: 900,
      hint: "something answered, but no probe could name it.",
    }),
  );
  render(<DiscoveryCard />);

  fireEvent.change(addressInput(), { target: { value: "192.168.77.1" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await screen.findByText("Answered, not identified:");
  assert.equal(screen.queryByText("SABnzbd"), null, "an open port is not SABnzbd");
  assert.equal(screen.queryByText("qBittorrent"), null, "nor qBittorrent");
  assert.equal(screen.queryByText("Kodi"), null, "nor Kodi");
  const body = document.body.textContent ?? "";
  assert.match(body, /192\.168\.77\.1:8080/);
  assert.match(body, /HTTP 400/);
  assert.doesNotMatch(body, /Nothing answered/, "something did answer");
  assertNoForbiddenText();
});

test("the manual fallback offers the catalogue and asks for an address per app", async () => {
  stub = installFetch(handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }));
  render(<DiscoveryCard />);

  fireEvent.click(screen.getByRole("button", { name: /I know what I run/ }));

  const jellyfin = await screen.findByLabelText("Jellyfin");
  fireEvent.click(jellyfin);

  assert.ok(screen.getByLabelText("Jellyfin address"), "an address field appears for the picked app");
  assert.equal(
    screen.queryByLabelText("Jellyfin API key"),
    null,
    "no generic credential field: the panel a pick opens asks for its own key",
  );
  assert.equal(screen.queryByText("API key or password"), null, "the dead field is gone");
  assert.ok(
    screen.getByRole("button", { name: "Add Jellyfin" }),
    "the pick stores the integration; the library read follows the save",
  );
  assertNoForbiddenText();
});

test("a possible media server offers the same one Add action", async () => {
  const possibleJellyfin = {
    ...CONFIRMED,
    confidence: "possible",
    evidence: [{ app: "jellyfin", seen: "port 8096 answered" }],
  };
  stub = installFetch(
    handler({
      hosts: ["192.168.1.50"],
      ports: [8096],
      candidates: [possibleJellyfin],
      probes: 20,
      durationMs: 900,
      hint: null,
    }),
  );
  render(<DiscoveryCard />);

  assert.equal(screen.queryByRole("button", { name: "Add Jellyfin" }), null, "nothing before a scan");
  assert.equal(screen.queryByLabelText("Base URL"), null);

  await scan();
  await screen.findByText("Possible — one signal only, so check before connecting:");
  const add = await screen.findByRole("button", { name: "Add Jellyfin" });
  assert.ok(add, "one signal is not a confirmation, but it can still be saved and tested");
  assert.equal(
    screen.getByRole("link", { name: "Open Jellyfin at 192.168.1.50:8096 in a new tab" })
      .getAttribute("href"),
    "http://192.168.1.50:8096/",
    "the possible service can be opened without saving it",
  );
  assert.equal(screen.queryByLabelText("Base URL"), null, "the panel does not open itself");

  fireEvent.click(add);
  assert.equal(screen.getByLabelText<HTMLInputElement>("Base URL").value, "192.168.1.50");
  assert.equal(screen.getByLabelText("Base URL port").value, "8096");
  assertNoForbiddenText();
});

test("a confirmed media server shows Verified and one Add action", async () => {
  stub = installFetch(handler(SCAN_WITH_CONFIRMED));
  render(<DiscoveryCard />);

  await scan();
  await screen.findByText("Confirmed — two independent signals:");
  assert.ok(await screen.findByText("Verified"), "a second signal is a verdict, not a button");
  assert.equal(screen.queryByRole("button", { name: "Connect" }), null);
  assert.equal(
    screen.getByRole("link", { name: "Open Jellyfin at 192.168.1.50:8096 in a new tab" })
      .getAttribute("href"),
    "http://192.168.1.50:8096/",
  );
  assert.equal(screen.queryByLabelText("Base URL"), null, "the panel is closed until it is used");

  fireEvent.click(screen.getByRole("button", { name: "Add Jellyfin" }));
  const host = screen.getByLabelText<HTMLInputElement>("Base URL");
  assert.equal(host.value, "192.168.1.50", "the scan's host pre-fills the panel");
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("Base URL scheme")).value,
    "http",
    "the scan's scheme pre-fills the menu",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL port")).value,
    "8096",
    "the scan's port pre-fills its box",
  );
  const key = screen.getByLabelText<HTMLInputElement>(/API key/);
  assert.equal(key.type, "password", "the key is masked like the manual fallback's field");
  assert.equal(
    screen
      .getByRole("link", { name: "http://192.168.1.50:8096/web/#/dashboard/keys" })
      .getAttribute("href"),
    "http://192.168.1.50:8096/web/#/dashboard/keys",
    "the API-key field links to the discovered server's own keys page",
  );

  fireEvent.change(screen.getByLabelText("Base URL scheme"), { target: { value: "https" } });
  assert.equal(
    screen
      .getByRole("link", { name: "https://192.168.1.50:8096/web/#/dashboard/keys" })
      .getAttribute("href"),
    "https://192.168.1.50:8096/web/#/dashboard/keys",
    "editing the address moves the key page with it",
  );
  assertNoForbiddenText();
});

test("a refused API key is named as such, and the key is never rendered back", async () => {
  const SECRET = "jellyfin-key-9f3";
  stub = installFetch(
    handler(
      SCAN_WITH_CONFIRMED,
      [],
      () => json({ error: { message: "Unauthorized" } }, 401),
      {
        createIntegration: () => json({ instance: { id: "jellyfin-1" } }, 201),
        testIntegration: () => json({ ok: true }),
      },
    ),
  );
  render(<DiscoveryCard />);

  await scan();
  await screen.findByText("Confirmed — two independent signals:");
  await addJellyfin(SECRET);

  await screen.findByText(/refused that credential/);
  assert.equal((document.body.textContent ?? "").includes(SECRET), false, "the key is not in the text");
  assert.equal(document.body.innerHTML.includes(SECRET), false, "the key is not in the markup");
  assertNoForbiddenText();
});

test("an unreachable media server says so in a sentence a person can act on", async () => {
  stub = installFetch(
    handler(
      SCAN_WITH_CONFIRMED,
      [],
      () => json({ error: { message: "fetch failed" } }, 503),
      {
        createIntegration: () => json({ instance: { id: "jellyfin-1" } }, 201),
        testIntegration: () => json({ ok: true }),
      },
    ),
  );
  render(<DiscoveryCard />);

  await scan();
  await screen.findByText("Confirmed — two independent signals:");
  await addJellyfin();

  await screen.findByText(/Could not reach the media server at that address/);
  assertNoForbiddenText();
});

test("one PATCH writes the picked roots, and the page hears the same values", async () => {
  const SECRET = "jellyfin-key-abc";
  const applied: Partial<Record<MediaType, string>>[] = [];
  stub = installFetch(
    handler(SCAN_WITH_CONFIRMED, [], () => json(LIBRARIES), {
      createIntegration: () => json({ instance: { id: "jellyfin-1" } }, 201),
      testIntegration: () => json({ ok: true }),
    }),
  );
  render(<DiscoveryCard onRootsApplied={(roots) => applied.push(roots)} />);

  await scan();
  await screen.findByText("Confirmed — two independent signals:");
  await addJellyfin(SECRET);

  await screen.findByText("4 libraries on Jellyfin:");
  assert.ok(screen.getByText("Home videos"), "a library with no path is still listed");
  assert.ok(screen.getByText("/media/tv-old"), "every path is shown in mono");

  const music = screen.getByLabelText<HTMLSelectElement>("Music library");
  const movie = screen.getByLabelText<HTMLSelectElement>("Movie library");
  const tv = screen.getByLabelText<HTMLSelectElement>("TV library");
  assert.equal(music.value, "/media/music", "the suggestion is the default");
  assert.equal(movie.value, "/media/films");
  assert.equal(tv.value, "", "a type with no suggestion starts at leave alone");
  assert.equal(tv.options[0]?.value, "", "leave alone is the first option");

  // A type may be pointed at a library another type already uses: the person is
  // allowed to insist, they are simply not pre-selected into it.
  fireEvent.change(tv, { target: { value: "/media/tv-old" } });
  fireEvent.click(screen.getByRole("button", { name: "Use these paths" }));

  await screen.findByText(/Changed media\.music\.library_root/);

  const patches = stub.calls.filter(
    (call) => call.url === "/api/settings" && call.method === "PATCH",
  );
  assert.equal(patches.length, 1, "one PATCH for every picked type");
  assert.deepEqual(patches[0]?.body, {
    updates: [
      { key: "media.music.library_root", value: "/media/music", note: "set from /setup libraries" },
      { key: "media.movie.library_root", value: "/media/films", note: "set from /setup libraries" },
      { key: "media.tv.library_root", value: "/media/tv-old", note: "set from /setup libraries" },
    ],
  });
  assert.deepEqual(applied, [{ music: "/media/music", movie: "/media/films", tv: "/media/tv-old" }]);
  const html = document.body.innerHTML;
  const at = html.indexOf(SECRET);
  assert.equal(
    at,
    -1,
    `the key is never rendered back; context: ${html.slice(Math.max(0, at - 240), at + 60)}`,
  );
  assertNoForbiddenText();
});

test("the manual path saves the integration and reads its libraries", async () => {
  const reads: { baseUrl?: string }[] = [];
  stub = installFetch(
    handler(
      { hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null },
      [],
      (call) => {
        reads.push(call.body as { baseUrl: string });
        return json(LIBRARIES);
      },
      {
        createIntegration: () => json({ instance: { id: "jellyfin-1" } }, 201),
        testIntegration: () => json({ ok: true }),
      },
    ),
  );
  render(<DiscoveryCard />);

  fireEvent.click(screen.getByRole("button", { name: /I know what I run/ }));
  fireEvent.click(await screen.findByLabelText("Jellyfin"));
  fireEvent.change(screen.getByLabelText("Jellyfin address"), {
    target: { value: "jellyfin.lan:8096" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add Jellyfin" }));

  const host = screen.getByLabelText<HTMLInputElement>("Base URL");
  assert.equal(host.value, "jellyfin.lan");
  assert.equal(screen.getByLabelText<HTMLSelectElement>("Base URL scheme").value, "http");
  assert.equal(screen.getByLabelText("Base URL port").value, "8096");

  fireEvent.change(screen.getByLabelText(/API key/), { target: { value: "key-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Add integration" }));

  await screen.findByText("Jellyfin was added and answers.");
  await waitFor(() => assert.equal(reads.length, 1));
  assert.equal(
    reads[0]?.baseUrl,
    "http://jellyfin.lan:8096",
    "the typed name and port are sent as an absolute URL",
  );
  assertNoForbiddenText();
});

test("stopping the scan keeps the findings it already made", async () => {
  const candidate = {
    host: "192.168.1.50",
    port: 8096,
    app: "jellyfin",
    label: "Jellyfin",
    kind: "media-server" as const,
    evidence: [
      { app: "jellyfin", seen: "port 8096 answered" },
      { app: "jellyfin", seen: "Jellyfin Server" },
    ],
    confidence: "confirmed" as const,
  };
  let cancelled = false;
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const first = [
        {
          type: "started",
          target: "192.168.1.0/24",
          hosts: 254,
          ports: 16,
          concurrency: 8,
          timeoutMs: 1_500,
        },
        {
          type: "progress",
          done: 42,
          total: 254,
          host: "192.168.1.42",
          found: 1,
          candidates: [candidate],
        },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join("");
      controller.enqueue(encoder.encode(first));
      void gate.then(() => {
        if (!cancelled) controller.close();
      });
    },
    cancel() {
      cancelled = true;
      release();
    },
  });
  stub = installFetch((call) => {
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }
    return handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null })(call);
  });
  render(<DiscoveryCard />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.0/24" } });
  fireEvent.click(screen.getByRole("button", { name: "Scan my network" }));

  await waitFor(() => {
    const row = findingRow("Jellyfin");
    assert.match(row.textContent ?? "", /192\.168\.1\.50:8096/);
  });
  const add = await screen.findByRole("button", { name: "Add Jellyfin" });
  fireEvent.click(screen.getByRole("button", { name: "Stop scan" }));

  await screen.findByText(/Scan stopped after 42 of 254 hosts/);
  assert.ok(screen.getByText("Found before you stopped:"));
  assert.ok(
    screen.getByRole("button", { name: "Add Jellyfin" }),
    "the finding is still actionable after the stop",
  );
  assert.equal(document.querySelector("[data-scan-progress]"), null);
  assert.equal(add.isConnected, false, "the live list was replaced by the stopped list");
  assertNoForbiddenText();
});

/** What `GET /api/providers/implementations?kind=download-client` publishes. */
const QBT_IMPLEMENTATION = {
  id: "qbittorrent",
  kind: "download-client",
  label: "qBittorrent",
  available: true,
  unavailableReason: null,
  settings: [
    { field: "baseUrl", kind: "url", required: true, help: "Absolute http or https URL." },
    {
      field: "port",
      kind: "integer",
      required: false,
      min: 1,
      max: 65535,
      help: "Optional port override.",
    },
    { field: "username", kind: "text", required: false, help: "Web UI sign-in name." },
    {
      field: "pathMappings",
      kind: "text-list",
      required: false,
      help: "<client path>=<local path>",
    },
  ],
  secrets: [
    {
      field: "password",
      required: false,
      requiredWith: "username",
      help: "Web UI password.",
    },
  ],
  defaults: {},
};

const QBT_CONFIRMED = {
  host: "192.168.1.50",
  port: 8080,
  app: "qbittorrent",
  label: "qBittorrent",
  kind: "download-client",
  evidence: [
    { app: "qbittorrent", seen: "port 8080 answered" },
    { app: "qbittorrent", seen: "/api/v2/app/version named v4.6.2" },
  ],
  confidence: "confirmed",
};

const EMBY_CONFIRMED = {
  ...CONFIRMED,
  app: "emby",
  label: "Emby",
  evidence: [
    { app: "emby", seen: "port 8096 answered" },
    { app: "emby", seen: "/System/Info/Public named Emby" },
  ],
};

const PLEX_CONFIRMED = {
  host: "192.168.1.50",
  port: 32400,
  app: "plex",
  label: "Plex",
  kind: "media-server",
  evidence: [
    { app: "plex", seen: "port 32400 answered" },
    { app: "plex", seen: "/identity named Plex 1.41.2" },
  ],
  confidence: "confirmed",
};

const SONARR_CONFIRMED = {
  host: "192.168.1.50",
  port: 8989,
  app: "sonarr",
  label: "Sonarr",
  kind: "manager",
  evidence: [
    { app: "sonarr", seen: "port 8989 answered" },
    { app: "sonarr", seen: "/api/v3/system/status named Sonarr" },
  ],
  confidence: "confirmed",
};

function scanReport(...candidates: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    hosts: ["192.168.1.50"],
    ports: candidates.map((candidate) => Number(candidate.port)),
    candidates: [...candidates],
    probes: 20,
    durationMs: 900,
    hint: null,
  };
}

test("a confirmed download client offers Add and posts the adapter's own fields", async () => {
  const SECRET = "qbt-pass-9f3";
  const taken = uniqueProviderId("qbittorrent", "192.168.1.50", 8080, []);
  stub = installFetch(
    handler(scanReport(QBT_CONFIRMED), [], null, {
      implementations: () => json({ implementations: [QBT_IMPLEMENTATION] }),
      providers: () => json({ providers: [{ id: taken }], count: 1 }),
      createProvider: (call) => json({ provider: { id: (call.body as { id: string }).id } }, 201),
      testProvider: () => json({ result: { ok: true } }),
    }),
  );
  render(<DiscoveryCard />);

  await scan();
  fireEvent.click(await screen.findByRole("button", { name: "Add qBittorrent" }));

  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Client name")).value,
    "qBittorrent",
    "the probe's label is the name, not a blank field",
  );
  const panel = screen.getByRole("region", { name: "New qBittorrent client" });
  const baseUrl = within(panel).getByLabelText<HTMLInputElement>("qBittorrent address");
  assert.equal(baseUrl.value, "192.168.1.50", "the scan's own host is pre-filled");
  assert.equal(
    (within(panel).getByLabelText<HTMLSelectElement>("qBittorrent address scheme")).value,
    "http",
    "the scan's own scheme is pre-filled",
  );
  assert.equal(
    (within(panel).getByLabelText<HTMLInputElement>("qBittorrent address port")).value,
    "8080",
    "the scan's own port is pre-filled",
  );
  assert.ok(within(panel).getByLabelText(/^Username/), "the adapter's declared fields are rendered");

  fireEvent.change(within(panel).getByLabelText(/^Password/), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: "Add client" }));

  await screen.findByText("qBittorrent was added and answers.");

  const created = stub.calls.find(
    (call) => call.url === "/api/providers" && call.method === "POST",
  );
  assert.ok(created !== undefined, "the provider create was sent");
  const body = created.body as Record<string, unknown>;
  assert.equal(body.id, `${taken}-2`, "an id the registry already holds is never reused");
  assert.equal(body.kind, "download-client");
  assert.equal(body.implementation, "qbittorrent");
  assert.equal(body.name, "qBittorrent");
  assert.deepEqual(body.settings, { baseUrl: "http://192.168.1.50:8080" });
  assert.deepEqual(body.secrets, { password: SECRET });
  assert.ok(
    stub.calls.some(
      (call) => call.url === `/api/providers/${encodeURIComponent(String(body.id))}/test`,
    ),
    "the new row is tested through its own route",
  );

  const html = document.body.innerHTML;
  const at = html.indexOf(SECRET);
  assert.equal(
    at,
    -1,
    `the credential is never rendered; context: ${html.slice(Math.max(0, at - 240), at + 60)}`,
  );
  assertNoForbiddenText();
});

test("a confirmed Jellyfin is added through the integration route and then tested", async () => {
  const SECRET = "jellyfin-key-42";
  stub = installFetch(
    handler(SCAN_WITH_CONFIRMED, [], null, {
      createIntegration: () => json({ instance: { id: "jellyfin-1" } }, 201),
      testIntegration: () => json({ ok: true, kind: "jellyfin" }),
    }),
  );
  render(<DiscoveryCard />);

  await scan();
  fireEvent.click(await screen.findByRole("button", { name: "Add Jellyfin" }));

  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Integration name")).value,
    "Jellyfin",
    "the probe's label is the name",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL *")).value,
    "192.168.1.50",
    "the scan's host is pre-filled",
  );
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("Base URL scheme")).value,
    "http",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL port")).value,
    "8096",
  );

  fireEvent.change(screen.getByLabelText(/API key/), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: "Add integration" }));

  await screen.findByText("Jellyfin was added and answers.");

  const created = stub.calls.find(
    (call) => call.url === "/api/integrations" && call.method === "POST",
  );
  assert.ok(created !== undefined, "the integration create was sent");
  assert.deepEqual(created.body, {
    kind: "jellyfin",
    name: "Jellyfin",
    baseUrl: "http://192.168.1.50:8096",
    apiKey: SECRET,
  });
  assert.ok(
    stub.calls.some(
      (call) => call.url === "/api/integrations/jellyfin-1/test" && call.method === "POST",
    ),
    "the new instance is tested through its own route",
  );

  const html = document.body.innerHTML;
  const at = html.indexOf(SECRET);
  assert.equal(
    at,
    -1,
    `the credential is never rendered; context: ${html.slice(Math.max(0, at - 240), at + 60)}`,
  );
  assertNoForbiddenText();
});

test("a confirmed Emby is added through the integration route and then tested", async () => {
  const SECRET = "emby-key-42";
  stub = installFetch(
    handler(scanReport(EMBY_CONFIRMED), [], null, {
      createIntegration: () => json({ instance: { id: "emby-1" } }, 201),
      testIntegration: () => json({ ok: true, kind: "emby" }),
    }),
  );
  render(<DiscoveryCard />);

  await scan();
  fireEvent.click(await screen.findByRole("button", { name: "Add Emby" }));

  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Integration name")).value,
    "Emby",
    "the descriptor's label is the name",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL *")).value,
    "192.168.1.50",
    "the scan's host is pre-filled",
  );
  assert.equal(
    (screen.getByLabelText<HTMLSelectElement>("Base URL scheme")).value,
    "http",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL port")).value,
    "8096",
  );

  fireEvent.change(screen.getByLabelText(/API key/), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: "Add integration" }));

  await screen.findByText("Emby was added and answers.");

  const created = stub.calls.find(
    (call) => call.url === "/api/integrations" && call.method === "POST",
  );
  assert.ok(created !== undefined, "the integration create was sent");
  assert.deepEqual(created.body, {
    kind: "emby",
    name: "Emby",
    baseUrl: "http://192.168.1.50:8096",
    apiKey: SECRET,
  });
  assert.ok(
    stub.calls.some(
      (call) => call.url === "/api/integrations/emby-1/test" && call.method === "POST",
    ),
    "the new instance is tested through its own route",
  );
  assert.equal(document.body.innerHTML.includes(SECRET), false, "the credential is never rendered");
  assertNoForbiddenText();
});

test("a confirmed Plex is added through the integration route with a Plex token", async () => {
  const SECRET = "plex-token-42";
  stub = installFetch(
    handler(scanReport(PLEX_CONFIRMED), [], null, {
      createIntegration: () => json({ instance: { id: "plex-1" } }, 201),
      testIntegration: () => json({ ok: true, kind: "plex" }),
    }),
  );
  render(<DiscoveryCard />);

  await scan();
  fireEvent.click(await screen.findByRole("button", { name: "Add Plex" }));

  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Integration name")).value,
    "Plex",
    "the descriptor's label is the name",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL *")).value,
    "192.168.1.50",
    "the scan's host is pre-filled",
  );
  assert.equal(
    (screen.getByLabelText<HTMLInputElement>("Base URL port")).value,
    "32400",
    "the scan's port is pre-filled",
  );
  assert.ok(screen.getByLabelText(/Plex token/), "the secret is labelled as a Plex token");

  fireEvent.change(screen.getByLabelText(/Plex token/), { target: { value: SECRET } });
  fireEvent.click(screen.getByRole("button", { name: "Add integration" }));

  await screen.findByText("Plex was added and answers.");

  const created = stub.calls.find(
    (call) => call.url === "/api/integrations" && call.method === "POST",
  );
  assert.ok(created !== undefined, "the integration create was sent");
  assert.deepEqual(created.body, {
    kind: "plex",
    name: "Plex",
    baseUrl: "http://192.168.1.50:32400",
    apiKey: SECRET,
  });
  assert.ok(
    stub.calls.some(
      (call) => call.url === "/api/integrations/plex-1/test" && call.method === "POST",
    ),
    "the new instance is tested through its own route",
  );
  assert.equal(document.body.innerHTML.includes(SECRET), false, "the credential is never rendered");
  assertNoForbiddenText();
});

test("a manager candidate offers its import without posting on its own", async () => {
  stub = installFetch(handler(scanReport(SONARR_CONFIRMED)));
  render(<DiscoveryCard />);

  await scan();
  await screen.findByText("Import settings");
  const row = findingRow("Sonarr");
  assert.match(row.textContent ?? "", /Verified/, "the status still says what the sweep knows");
  assert.doesNotMatch(row.textContent ?? "", /Unsupported/, "a manager is no longer a dead row");

  assert.equal(screen.queryByRole("button", { name: /^Add/ }), null, "a manager is not a client form");
  const creates = stub.calls.filter(
    (call) => call.method === "POST" && (call.url === "/api/providers" || call.url === "/api/integrations"),
  );
  assert.equal(creates.length, 0, "opening the panel is a click, not a side effect of the scan");

  // The row's button opens the panel the picker uses, pre-filled with the
  // address the sweep found: the top of the card is not a form nobody reached.
  fireEvent.click(within(row).getByRole("button", { name: "Import settings" }));
  const panel = await screen.findByRole("region", { name: "Import settings from Sonarr" });
  assert.equal(
    (within(panel).getByLabelText<HTMLInputElement>("Sonarr import address")).value,
    "192.168.1.50",
  );
  assert.equal(
    (within(panel).getByLabelText<HTMLInputElement>("Sonarr import address port")).value,
    "8989",
  );
  assertNoForbiddenText();
});

test("a scan hit this build cannot store is one Unsupported pill with no action", async () => {
  const kodi = {
    host: "192.168.1.60",
    port: 8080,
    app: "kodi",
    label: "Kodi",
    kind: "media-server",
    evidence: [{ app: "kodi", seen: "port 8080 answered" }],
    confidence: "possible",
  };
  stub = installFetch(handler(scanReport(kodi)));
  render(<DiscoveryCard />);

  await scan();
  await screen.findByText("Unsupported");
  const row = findingRow("Kodi");
  assert.equal(
    row.querySelector("button"),
    null,
    "a pill says it cannot be stored, so the row offers no action",
  );
  assert.doesNotMatch(
    row.textContent ?? "",
    /could be|shares the port|not supported in this build/,
    "no row repeats the reason the pill already gives",
  );
  assertNoForbiddenText();
});

test("a discovered client with no adapter is one Unsupported pill, not a form", async () => {
  const unknown = { ...QBT_CONFIRMED, app: "rtorrent2", label: "rTorrent Two" };
  stub = installFetch(
    handler(scanReport(unknown), [], null, {
      implementations: () => json({ implementations: [QBT_IMPLEMENTATION] }),
      providers: () => json({ providers: [], count: 0 }),
    }),
  );
  render(<DiscoveryCard />);

  await scan();
  await screen.findByText("Unsupported");
  const row = findingRow("rTorrent Two");
  assert.match(row.textContent ?? "", /Unsupported/);
  assert.doesNotMatch(row.textContent ?? "", /no adapter/);
  assert.equal(screen.queryByRole("button", { name: /^Add/ }), null, "no form for an unknown app");
  assertNoForbiddenText();
});

test("a row that was added but does not answer is described differently", async () => {
  stub = installFetch(
    handler(scanReport(QBT_CONFIRMED), [], null, {
      implementations: () => json({ implementations: [QBT_IMPLEMENTATION] }),
      providers: () => json({ providers: [], count: 0 }),
      createProvider: (call) => json({ provider: { id: (call.body as { id: string }).id } }, 201),
      testProvider: () => json({ result: { ok: false, message: "connection refused" } }),
    }),
  );
  render(<DiscoveryCard />);

  await scan();
  fireEvent.click(await screen.findByRole("button", { name: "Add qBittorrent" }));
  fireEvent.click(screen.getByRole("button", { name: "Add client" }));

  await screen.findByText(/qBittorrent was added, but it does not answer yet: connection refused/);
  assert.equal(
    (document.body.textContent ?? "").includes("qBittorrent was added and answers."),
    false,
    "a row that exists is not reported as a row that works",
  );
  assertNoForbiddenText();
});

test("the picker is generated from the catalogue, so a manager is offered and an unsupported app is not pickable", async () => {
  stub = installFetch(handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }));
  render(<DiscoveryCard />);

  fireEvent.click(screen.getByRole("button", { name: /I know what I run/ }));

  // Sonarr is in the catalogue, so the picker must offer it. The hand-typed list
  // this replaced could not: it mirrored five probes and lost the managers.
  const sonarr = (await screen.findByLabelText<HTMLInputElement>("Sonarr"));
  assert.equal(sonarr.disabled, false, "an importable manager is pickable");

  // Plex has an adapter now, so it is pickable.
  const plex = screen.getByLabelText<HTMLInputElement>("Plex");
  assert.equal(plex.disabled, false);
  assert.equal(plex.getAttribute("aria-describedby"), null);

  // Kodi is the remaining media server with no transport; it is listed and named.
  const kodi = screen.getByLabelText<HTMLInputElement>("Kodi");
  assert.equal(kodi.disabled, true);
  assert.match(kodi.title, /not supported in this build/);

  // An app we can actually add stays pickable.
  const qbittorrent = screen.getByLabelText<HTMLInputElement>("qBittorrent");
  assert.equal(qbittorrent.disabled, false);

  // A disabled input shows no native tooltip, so the row carries a styled
  // hover tooltip and ties the same sentence to the checkbox for a screen reader.
  assert.equal(
    sonarr.getAttribute("aria-describedby"),
    null,
    "an importable manager has no blocker to describe",
  );
  assert.equal(
    sonarr.closest(".setup-app-tip")?.getAttribute("data-tip"),
    null,
    "an importable manager has no tooltip to show",
  );
  const kodiReason = document.getElementById(kodi.getAttribute("aria-describedby") ?? "");
  assert.ok(kodiReason, "the Kodi checkbox points at a reason element");
  assert.match(kodiReason.textContent ?? "", /Kodi is recognised, but not supported in this build/);
  assert.equal(
    qbittorrent.getAttribute("aria-describedby"),
    null,
    "a pickable app has no blocker to describe",
  );
  assert.equal(
    qbittorrent.closest(".setup-app-tip")?.getAttribute("data-tip"),
    null,
    "a pickable app has no tooltip to show",
  );

  // The three sections are labelled, so what each row can do is not a guess.
  assert.ok(screen.getByText("Media servers"));
  assert.ok(screen.getByText("Download clients"));
  assert.ok(screen.getByText(/Migration — import an \*arr's settings/));
});

test("picking qBittorrent offers a real add action that opens the adapter panel", async () => {
  stub = installFetch(
    handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null }, [], null, {
      implementations: () => json({ implementations: [QBT_IMPLEMENTATION] }),
      providers: () => json({ providers: [], count: 0 }),
    }),
  );
  render(<DiscoveryCard />);

  fireEvent.click(screen.getByRole("button", { name: /I know what I run/ }));
  fireEvent.click(await screen.findByLabelText("qBittorrent"));

  assert.equal(
    screen.queryByText("API key or password"),
    null,
    "the generic field whose value went nowhere is gone",
  );
  const add = (await screen.findByRole<HTMLButtonElement>("button", { name: "Add qBittorrent" }));
  await waitFor(() =>
    assert.match(document.body.textContent ?? "", /Enter the address or local name/),
  );
  assert.equal(add.disabled, true, "nothing can be added from an empty address");

  fireEvent.change(screen.getByLabelText("qBittorrent address"), {
    target: { value: "https://qbt.lan/prefix" },
  });
  await waitFor(() => assert.equal(add.disabled, false));
  fireEvent.click(add);

  const panel = await screen.findByRole("region", { name: "New qBittorrent client" });
  const baseUrl = within(panel).getByLabelText<HTMLInputElement>("qBittorrent address");
  assert.equal(baseUrl.value, "qbt.lan");
  assert.equal(
    (within(panel).getByLabelText<HTMLSelectElement>("qBittorrent address scheme")).value,
    "https",
    "a typed full URL keeps its scheme instead of being rewritten",
  );
  assert.equal(
    (within(panel).getByLabelText<HTMLInputElement>("qBittorrent address path")).value,
    "/prefix",
    "and its prefix",
  );
  assert.equal(within(panel).queryByLabelText("qBittorrent API key"), null);
  assert.ok(
    within(panel).getByLabelText(/^Password/),
    "the adapter's declared secret is asked for in the panel, not in the picker row",
  );
  assertNoForbiddenText();
});

test("a running scan can be stopped, and the wizard returns to idle without an error", async () => {
  let signal: AbortSignal | null = null;
  const base = handler({ hosts: [], ports: [], candidates: [], probes: 0, durationMs: 0, hint: null });
  stub = installFetch((call) => {
    if (call.url === "/api/setup/scan" && call.method === "POST") {
      signal = call.init.signal ?? null;
      // What fetch does with a signal: reject only when the caller aborts.
      return new Promise<Response>((_resolve, reject) => {
        call.init.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("This operation was aborted", "AbortError")),
          { once: true },
        );
      });
    }
    return base(call);
  });
  render(<DiscoveryCard />);

  fireEvent.change(addressInput(), { target: { value: "192.168.1.50" } });
  const idle = screen.getByRole<HTMLButtonElement>("button", { name: "Scan my network" });
  fireEvent.click(idle);

  const stopping = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Stop scan",
  });
  assert.equal(stopping, idle, "the same control switches from start to stop");
  assert.equal(stopping.disabled, false, "the stop action is available while the sweep runs");
  assert.equal(
    screen.queryByRole("button", { name: "Scanning…" }),
    null,
    "there is no dead second control to compete with it",
  );
  assert.ok(signal !== null, "the scan request carried a signal");

  fireEvent.click(stopping);

  assert.equal(signal?.aborted, true, "the stop aborts the request that is in flight");
  await screen.findByText(/Scan stopped before it finished\. Nothing was found before it stopped\./);
  assert.equal(screen.queryByRole("button", { name: "Stop scan" }), null, "nothing is left to stop");
  assert.equal(
    (screen.getByRole<HTMLButtonElement>("button", { name: "Scan my network" })).disabled,
    false,
    "the idle form is back, with the target still filled in",
  );
  assert.equal(screen.queryByRole("alert"), null, "a deliberate stop is not an error");
  assert.equal(
    (document.body.textContent ?? "").includes("This operation was aborted"),
    false,
    "the transport's abort message is never shown as a failure",
  );
  assertNoForbiddenText();
});
