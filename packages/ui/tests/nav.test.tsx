import "./dom";

import React from "react";
import { test, afterEach, after } from "node:test";
import assert from "node:assert/strict";

import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { Shell } from "../components/Shell";
import type { Feature, FeatureStatus } from "../lib/types";
import {
  deferred,
  installFetch,
  json,
  overviewFixture,
  type FetchHandler,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function featuresBody(statuses: Record<string, FeatureStatus>): {
  counts: Record<FeatureStatus, number>;
  features: Feature[];
} {
  const features: Feature[] = Object.entries(statuses).map(([id, status]) => ({
    id,
    area: "monitor",
    label: id,
    status,
    summary: `${id} summary`,
  }));
  const counts: Record<FeatureStatus, number> = { ready: 0, partial: 0, planned: 0 };
  for (const feature of features) counts[feature.status] += 1;
  return { counts, features };
}

function mediaBody(enabled: readonly string[]): Record<string, unknown> {
  return {
    media: ["music", "movie", "tv"].map((type) => ({
      mediaType: type,
      enabled: enabled.includes(type),
      domains: [],
      library: 0,
      wanted: 0,
      settings: 0,
    })),
    enabled,
    count: 3,
  };
}

function route(
  features: () => Response | Promise<Response>,
  media: () => Response | Promise<Response> = () => json(mediaBody(["music", "movie", "tv"])),
): FetchHandler {
  return (call) => {
    if (call.url.startsWith("/api/features")) return features();
    if (call.url.startsWith("/api/media")) return media();
    if (call.url.startsWith("/api/overview")) return json(overviewFixture());
    return json({ error: { message: `unexpected ${call.url}` } }, 404);
  };
}

function linkTo(container: HTMLElement, feature: string): HTMLAnchorElement | null {
  return container.querySelector<HTMLAnchorElement>(`a[data-feature="${feature}"]`);
}

function renderShell(): HTMLElement {
  const { container } = render(
    <Shell title="Nav test">
      <p>body</p>
    </Shell>,
  );
  return container;
}

test("the sidebar footer shows the schema without metadata attribution text", () => {
  stub = installFetch(route(() => json(featuresBody({}))));
  const container = renderShell();
  const sidebar = container.querySelector(".sidebar");
  assert.ok(sidebar);
  const text = sidebar.textContent ?? "";
  assert.match(text, /schema/i);
  assert.doesNotMatch(text, /TMDB|MusicBrainz|Metadata by/);
  assert.equal(sidebar.querySelector('a[href="https://musicbrainz.org"]'), null);
  assert.equal(sidebar.querySelector('a[href="https://www.themoviedb.org"]'), null);
});

test("navigation has a skip destination, a current page and a compact-menu disclosure", () => {
  stub = installFetch(route(() => json(featuresBody({}))));
  const container = renderShell();
  const main = container.querySelector("main");
  assert.equal(container.querySelector(".skip-link")?.getAttribute("href"), `#${main?.id}`);
  assert.equal(main?.getAttribute("tabindex"), "-1");
  assert.equal(container.querySelector("h1")?.textContent, "Nav test");
  // The start page is the library now; no nav entry owns "/" itself.
  assert.equal(container.querySelector("nav [aria-current='page']"), null);

  const toggle = container.querySelector("button[aria-controls='primary-navigation']");
  assert.ok(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  fireEvent.click(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(container.querySelector(".sidebar")?.getAttribute("data-menu-open"), "true");
});

test("the lockup is the way back to the landing route, which has no nav entry", () => {
  // `/` is the library after setup and the wizard before it, and it owns no nav
  // row, so the lockup is the only link to it. The drift check reads the source
  // for this and can be satisfied by a commented-out tag; this renders it.
  stub = installFetch(route(() => json(featuresBody({}))));
  const container = renderShell();

  const home = container.querySelector<HTMLAnchorElement>("a.brand");
  assert.equal(home?.getAttribute("href"), "/");
  assert.equal(home?.getAttribute("aria-label"), "freebootarr home");
});

test("a ready feature renders no 'soon' and stays a link", async () => {
  stub = installFetch(route(() => json(featuresBody({ "downloads.queue": "ready" }))));

  const container = renderShell();

  await waitFor(() => {
    assert.equal(linkTo(container, "downloads.queue")?.getAttribute("data-status"), "ready");
  });
  const link = linkTo(container, "downloads.queue");
  assert.ok(link !== null);
  assert.equal(link.getAttribute("href"), "/downloads");
  assert.doesNotMatch(link.textContent ?? "", /soon/);
});

test("a partial feature renders no 'soon' either", async () => {
  stub = installFetch(route(() => json(featuresBody({ "downloads.queue": "partial" }))));

  const container = renderShell();

  await waitFor(() => {
    assert.equal(linkTo(container, "downloads.queue")?.getAttribute("data-status"), "partial");
  });
  assert.doesNotMatch(linkTo(container, "downloads.queue")?.textContent ?? "", /soon/);
});

test("a planned feature renders 'soon' once the matrix answers", async () => {
  stub = installFetch(route(() => json(featuresBody({ "downloads.queue": "planned" }))));

  const container = renderShell();

  await waitFor(() => {
    assert.equal(linkTo(container, "downloads.queue")?.getAttribute("data-status"), "planned");
    assert.match(linkTo(container, "downloads.queue")?.textContent ?? "", /soon/);
  });
  // A planned screen is still a real page; the marker never disables the link.
  assert.equal(linkTo(container, "downloads.queue")?.getAttribute("href"), "/downloads");
  assert.equal(linkTo(container, "downloads.queue")?.getAttribute("aria-disabled"), null);
});

test("an in-flight matrix shows no markers rather than a stale claim", async () => {
  const pending = deferred<Response>();
  stub = installFetch(
    route(() => pending.promise),
  );

  const container = renderShell();

  // The shell itself renders; the matrix has not answered.
  assert.match(document.body.textContent ?? "", /Downloads/);
  assert.doesNotMatch(document.body.textContent ?? "", /soon/);

  pending.resolve(json(featuresBody({ "downloads.queue": "planned" })));

  await waitFor(() => {
    assert.match(linkTo(container, "downloads.queue")?.textContent ?? "", /soon/);
  });
});

test("a failed matrix shows no markers and no invented status", async () => {
  stub = installFetch(
    route(() => json({ error: { message: "the feature matrix is unavailable" } }, 500)),
  );

  const container = renderShell();

  await waitFor(() => {
    const links = [...container.querySelectorAll<HTMLAnchorElement>("nav a[data-feature]")];
    assert.ok(links.length > 0);
    for (const link of links) {
      assert.equal(link.getAttribute("data-status"), "unknown");
      assert.doesNotMatch(link.textContent ?? "", /soon/);
    }
  });
});

test("every nav item still renders with an href while the matrix fails", async () => {
  stub = installFetch(route(() => json({ error: { message: "down" } }, 500)));

  const container = renderShell();

  await waitFor(() => {
    const links = [...container.querySelectorAll<HTMLAnchorElement>("nav a[href]")];
    const hrefs = links.map((link) => link.getAttribute("href") ?? "");
    // Named routes rather than a count: a new screen must not fail this test,
    // and a lost screen must. This is the Shell's surface, not the matrix.
    for (const required of [
      "/library",
      "/dashboard",
      "/events",
      "/discover",
      "/downloads",
      "/taste",
      "/logs",
      "/plugins",
      "/settings",
      "/diagnostics",
    ]) {
      assert.ok(hrefs.includes(required), `nav lost ${required}`);
    }
    for (const link of links) {
      assert.ok((link.getAttribute("href") ?? "").startsWith("/"));
      assert.ok((link.textContent ?? "").trim().length > 0);
    }
    assert.equal(
      container.querySelector('a[href="/lookup"]'),
      null,
      "the removed Lookup page is not a main-menu destination",
    );
    assert.equal(
      container.querySelector('a[href="/tags"]'),
      null,
      "the removed Tags page is not a main-menu destination",
    );
    assert.equal(
      container.querySelector('a[href="/decisions"]'),
      null,
      "decisions are part of Events, not a separate nav destination",
    );
    assert.equal(
      container.querySelector('nav a[href="/import"], nav a[href="/activity/import"]'),
      null,
      "the manual import page was removed, not a nav destination",
    );
    assert.equal(
      container.querySelector('nav a[href="/setup"]'),
      null,
      "the startup wizard is reached from Settings, not the primary nav",
    );
    assert.equal(
      container.querySelector('nav a[href="/jobs"]'),
      null,
      "scheduled tasks are a Settings category, not a primary nav destination",
    );
    assert.equal(
      container.querySelector('nav a[href="/clients"]'),
      null,
      "download clients are a Settings category, not a primary nav destination",
    );
    assert.equal(
      container.querySelector('nav a[href="/sites"]'),
      null,
      "sites are a Settings category, not a primary nav destination",
    );
    assert.equal(
      container.querySelector('nav a[href="/integrations"]'),
      null,
      "media servers are a Settings category, not a primary nav destination",
    );
    assert.equal(
      container.querySelector('nav a[href="/auth"], nav a[href="/tokens"]'),
      null,
      "access and tokens are a Settings category, not primary nav destinations",
    );
  });
});

after(() => {
  document.body.innerHTML = "";
});

test("the nav groups Library, Discover and Taste under one Media heading", () => {
  stub = installFetch(route(() => json(featuresBody({}))));

  const container = renderShell();
  const nav = within(container).getByRole("navigation", { name: "Primary" });
  const labels = within(nav).getAllByRole("heading").map((node) => node.textContent);
  assert.deepEqual(labels, ["Media", "Activity", "Settings", "System"]);
  const media = within(nav).getByRole("group", { name: "Media" });
  assert.equal(within(media).getByRole("heading", { name: "Media" }).closest("a, button"), null);
  assert.deepEqual(
    within(media).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
    [["Library", "/library"], ["Discover", "/discover"], ["Taste", "/taste"]],
  );
  const settings = within(container).getByRole("group", { name: "Settings" });
  assert.equal(within(settings).getByRole("heading", { name: "Settings" }).closest("a, button"), null);
  assert.equal(within(settings).getByRole("link", { name: "Settings" }).getAttribute("href"), "/settings");

  const taste = linkTo(container, "taste");
  assert.ok(taste !== null);
  assert.equal(taste.getAttribute("href"), "/taste");
  assert.equal(taste.getAttribute("data-scope"), "");
  assert.equal(container.querySelector('a[href="/taste/inbox"]'), null);
  assert.equal(linkTo(container, "taste.inbox"), null);
  assert.equal(container.querySelector('a[href="/wanted"]'), null);
});

test("the dashboard sits under System and Setup stays out of the nav", () => {
  stub = installFetch(route(() => json(featuresBody({}))));

  const container = renderShell();
  const system = within(container).getByRole("group", { name: "System" });
  assert.equal(within(system).getByRole("link", { name: "Dashboard" }).getAttribute("href"), "/dashboard");
  assert.equal(
    within(system).queryByRole("link", { name: "Setup" }),
    null,
    "Setup is a hidden Settings tool, not a main-menu destination",
  );
  assert.equal(container.querySelector('nav a[href="/setup"]'), null);
});

test("Taste stays when music is disabled because Favourites covers movie and TV likes", async () => {
  stub = installFetch(
    route(
      () => json(featuresBody({})),
      () => json(mediaBody(["movie", "tv"])),
    ),
  );

  const container = renderShell();

  // The shell reads `/api/media` on mount; settle that read inside act so the
  // gated render is flushed before the assertions rather than after the test.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  assert.ok(container.querySelector('a[href="/taste"]') !== null);
  assert.equal(container.querySelector('a[href="/taste/inbox"]'), null);
  assert.equal(
    stub.calls.filter((call) => call.url === "/api/media").length,
    1,
    "the shell reads the media switches once per mount",
  );

  // Shared pages never gate: a wrong gate hides a page a person needs.
  for (const href of ["/taste", "/discover", "/library", "/settings", "/downloads"]) {
    assert.ok(
      container.querySelector(`a[href="${href}"]`) !== null,
      `a shared page lost ${href}`,
    );
  }
});

test("a failed /api/media renders every entry and says nothing about the failure", async () => {
  const pending = deferred<Response>();
  stub = installFetch(route(() => json(featuresBody({})), () => pending.promise));

  const container = renderShell();

  // In flight is not disabled: the nav renders whole while the switch is unknown.
  assert.ok(container.querySelector('a[href="/taste"]') !== null);

  await act(async () => {
    pending.resolve(json({ error: { message: "media scope is down" } }, 500));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  assert.ok(container.querySelector('a[href="/taste"]') !== null, "a failed read leaves every entry");
  assert.equal(
    (container.textContent ?? "").includes("media scope is down"),
    false,
    "the nav shows nothing about the failed switch read",
  );
});

test("a second mount reuses the shell's reads instead of asking again", async () => {
  let featureReads = 0;
  let mediaReads = 0;
  let overviewReads = 0;
  stub = installFetch((call) => {
    if (call.url.startsWith("/api/features")) {
      featureReads += 1;
      return json(featuresBody({ discover: "ready" }));
    }
    if (call.url.startsWith("/api/media")) {
      mediaReads += 1;
      return json(mediaBody(["music", "movie", "tv"]));
    }
    if (call.url.startsWith("/api/overview")) {
      overviewReads += 1;
      return json(overviewFixture());
    }
    return json({ error: { message: `unexpected ${call.url}` } }, 404);
  });

  const first = renderShell();
  await waitFor(() => assert.equal(linkTo(first, "discover")?.dataset.status, "ready"));
  assert.equal(featureReads, 1);
  cleanup();

  // A route change remounts the shell; the chrome is the same fact as before,
  // so it must paint from the cache rather than replay three reads.
  const container = renderShell();
  assert.equal(linkTo(container, "discover")?.dataset.status, "ready", "the matrix painted from the cache");
  await act(async () => {
    await Promise.resolve();
  });
  assert.equal(featureReads, 1);
  assert.equal(mediaReads, 1);
  assert.equal(overviewReads, 1);
});
