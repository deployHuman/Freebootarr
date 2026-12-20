/**
 * The first-run report, mounted the way `app.ts` mounts it.
 *
 * The state is a stub, so every combination below is exact and none of them
 * opens a database. What this file pins is the derivation: which facts make a
 * check ok, which checks can block `ready`, what `next` names, and when the
 * instance is still a first run. The HTTP cases pin the route's edges — one
 * verb, one path, and a sub-route that is ours to 404.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { ProviderKind } from "@freebootarr/core";
import type {
  SetupCheck,
  SetupDeps,
  SetupLookupFacts,
  SetupProviderRow,
  SetupReport,
  SetupState,
} from "../src/setup.js";

type SetupRoutes = typeof import("../src/setup.js");

interface ErrorPayload {
  error: { message: string };
}

function row(
  enabled: boolean,
  overrides: Partial<SetupProviderRow> = {},
): SetupProviderRow {
  return { enabled, implementation: "torznab", available: true, ...overrides };
}

interface StateOptions {
  readonly downloadRoot?: string;
  readonly libraryRoot?: string;
  readonly clients?: readonly SetupProviderRow[];
  readonly indexers?: readonly SetupProviderRow[];
  readonly libraryEntries?: number;
  /**
   * Lookup facts. The default is what an install that never opened the lookups
   * step reports: MusicBrainz usable as shipped, neither key stored — the same
   * facts a blank `lookups.tmdb_api_key` produces.
   */
  readonly lookups?: Partial<SetupLookupFacts>;
}

function lookupsFrom(overrides: Partial<SetupLookupFacts> = {}): SetupLookupFacts {
  return { musicbrainz: true, tmdb: false, acoustid: false, ...overrides };
}

function stateFrom(options: StateOptions): SetupState {
  return {
    roots: () => ({
      downloadRoot: options.downloadRoot ?? "",
      libraryRoot: options.libraryRoot ?? "",
    }),
    providers: (kind: ProviderKind) =>
      kind === "download-client"
        ? (options.clients ?? [])
        : (options.indexers ?? []),
    libraryEntries: () => options.libraryEntries ?? 0,
    lookups: () => lookupsFrom(options.lookups),
  };
}

function check(report: SetupReport, id: SetupCheck["id"]): SetupCheck {
  const found = report.checks.find((candidate) => candidate.id === id);
  assert.ok(found !== undefined, `the report is missing the ${id} check`);
  return found;
}

let routes: SetupRoutes;
let helpers: typeof import("../src/http.js");
let server: http.Server;
let base: string;
let deps: SetupDeps;

before(async () => {
  routes = await import("../src/setup.js");
  helpers = await import("../src/http.js");

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    void routes
      .handleSetup(request, response, url, url.pathname, request.method ?? "GET", deps)
      .then((handled) => {
        if (!handled) helpers.send(response, 404, { error: { message: "not ours" } });
      })
      .catch((error: unknown) => {
        if (error instanceof helpers.HttpError) {
          helpers.send(response, error.status, {
            error: {
              message: error.message,
              ...(error.details === undefined ? {} : { details: error.details }),
            },
          });
          return;
        }
        helpers.send(response, 500, { error: { message: "internal error" } });
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  deps = { state: stateFrom({}) };
});

async function request(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await fetch(`${base}${path}`, init);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

test("an empty install is a first run that starts at roots", () => {
  const report = routes.setupReport(stateFrom({}));

  assert.equal(report.firstRun, true);
  assert.equal(report.ready, false);
  assert.equal(report.next, "roots");
  assert.equal(report.checks.length, 5);
  assert.deepEqual(
    report.checks.map((entry) => [entry.id, entry.ok]),
    [
      ["roots", false],
      ["provider", false],
      ["site", false],
      ["library", false],
      ["lookups", false],
    ],
  );
  assert.match(check(report, "roots").detail, /import\.download_root is blank/);
  assert.match(check(report, "roots").detail, /import\.library_root is blank/);
  assert.match(check(report, "provider").detail, /No enabled download client/);
});

test("roots only: the next check is provider and it is no longer a first run", () => {
  const report = routes.setupReport(
    stateFrom({ downloadRoot: "/downloads", libraryRoot: "/library" }),
  );

  assert.equal(report.firstRun, false);
  assert.equal(report.next, "provider");
  assert.equal(check(report, "roots").ok, true);
  assert.equal(check(report, "roots").detail.includes("/downloads"), false);
});

test("roots and a client: the next check is indexer", () => {
  const report = routes.setupReport(
    stateFrom({
      downloadRoot: "/downloads",
      libraryRoot: "/library",
      clients: [row(true)],
    }),
  );

  assert.equal(report.next, "site");
  assert.equal(check(report, "provider").ok, true);
  assert.match(check(report, "provider").detail, /^1 enabled download client\.$/);
  assert.equal(report.ready, false);
});

test("all three blocking checks ok makes the install ready; the library stays informational", () => {
  const report = routes.setupReport(
    stateFrom({
      downloadRoot: "/downloads",
      libraryRoot: "/library",
      clients: [row(true)],
      indexers: [row(true)],
    }),
  );

  assert.equal(report.ready, true);
  assert.equal(report.next, null);
  // The library check is honest about an empty install without blocking it.
  assert.equal(check(report, "library").ok, false);
  assert.match(check(report, "library").detail, /never blocks ready|informational/);
});

test("the lookups check is last, informational and names what is unset", () => {
  const report = routes.setupReport(stateFrom({}));

  assert.deepEqual(
    report.checks.map((entry) => entry.id),
    ["roots", "provider", "site", "library", "lookups"],
  );
  const lookups = check(report, "lookups");
  assert.equal(lookups.ok, false);
  assert.match(lookups.detail, /MusicBrainz ready by default/);
  assert.match(lookups.detail, /TMDb and AcoustID not set/);
  assert.match(lookups.detail, /the app works without them/);
  assert.equal(report.next, "roots", "an informational check is never next");
});

test("one stored key leaves lookups not ok and names only the other service", () => {
  const report = routes.setupReport(stateFrom({ lookups: { tmdb: true } }));

  const lookups = check(report, "lookups");
  assert.equal(lookups.ok, false);
  assert.match(lookups.detail, /AcoustID not set/);
  assert.doesNotMatch(lookups.detail, /TMDb not set/);
  assert.match(lookups.detail, /the app works without it/);
});

test("configured keys change only the lookups check's ok and detail", () => {
  const install = {
    downloadRoot: "/downloads",
    libraryRoot: "/library",
    clients: [row(true)],
    indexers: [row(true)],
  } as const;

  const before = routes.setupReport(stateFrom(install));
  const after = routes.setupReport(
    stateFrom({ ...install, lookups: { tmdb: true, acoustid: true } }),
  );

  assert.equal(check(before, "lookups").ok, false);
  assert.equal(check(after, "lookups").ok, true);
  assert.match(check(after, "lookups").detail, /TMDb and AcoustID configured/);
  assert.match(check(after, "lookups").detail, /never a key value/);

  // `ready`, `next` and `firstRun` are byte-identical before and after the step.
  assert.equal(before.ready, true);
  assert.equal(after.ready, true);
  assert.equal(before.next, after.next);
  assert.equal(before.firstRun, after.firstRun);

  // And no other check moved, so a missing key cannot quietly fail one of them.
  const withoutLookups = (report: SetupReport): readonly SetupCheck[] =>
    report.checks.filter((entry) => entry.id !== "lookups");
  assert.deepEqual(withoutLookups(after), withoutLookups(before));
});

test("the lookups step never makes a fresh install stop being a first run", () => {
  const before = routes.setupReport(stateFrom({}));
  const after = routes.setupReport(
    stateFrom({ lookups: { tmdb: true, acoustid: true } }),
  );

  assert.equal(before.firstRun, true);
  assert.equal(after.firstRun, true);
  assert.equal(before.next, "roots");
  assert.equal(after.next, "roots");
  assert.equal(before.ready, false);
  assert.equal(after.ready, false);
});

test("lookups can never be next, whatever its ok says", () => {
  // The type gate: `next` names blocking checks only, so "lookups" must not be
  // assignable to it. The annotation fails to compile if that union widens.
  const excludedByType: "lookups" extends NonNullable<SetupReport["next"]>
    ? never
    : true = true;
  assert.equal(excludedByType, true);

  const report = routes.setupReport(
    stateFrom({
      downloadRoot: "/downloads",
      libraryRoot: "/library",
      clients: [row(true)],
      indexers: [row(true)],
    }),
  );
  assert.equal(report.ready, true);
  assert.equal(report.next, null);
  assert.equal(check(report, "lookups").ok, false, "the informational check is not ok here");
});

test("the search summary counts direct, generic and unavailable site rows", () => {
  const report = routes.setupReport(
    stateFrom({
      downloadRoot: "/downloads",
      libraryRoot: "/library",
      // A shipped definition carries its own implementation id, so it is a
      // direct row; the generic adapter is an endpoint (possibly Prowlarr); the
      // unavailable row counts even while disabled.
      indexers: [
        row(true, { implementation: "torrentleech" }),
        row(true, { implementation: "torznab" }),
        row(false, { implementation: "blutopia" }),
        row(false, { implementation: "newznab", available: false }),
      ],
    }),
  );

  assert.deepEqual(report.search, { enabled: 2, direct: 1, generic: 1, unavailable: 1 });
  assert.equal(check(report, "site").ok, true, "the check still counts only enabled rows");
});

test("a relative root fails the roots check but is not a first run", () => {
  const report = routes.setupReport(
    stateFrom({ downloadRoot: "downloads", libraryRoot: "/library" }),
  );

  assert.equal(report.firstRun, false);
  assert.equal(report.next, "roots");
  assert.equal(check(report, "roots").ok, false);
  assert.match(check(report, "roots").detail, /import\.download_root is not absolute \(downloads\)/);
});

test("only one blank root still fails roots", () => {
  const report = routes.setupReport(
    stateFrom({ downloadRoot: "/downloads", libraryRoot: "  " }),
  );

  assert.equal(report.next, "roots");
  assert.match(check(report, "roots").detail, /import\.library_root is blank/);
  assert.doesNotMatch(check(report, "roots").detail, /download_root is blank/);
});

test("a disabled client is configured but not enabled, and does not count", () => {
  const report = routes.setupReport(
    stateFrom({
      downloadRoot: "/downloads",
      libraryRoot: "/library",
      clients: [row(false)],
      indexers: [row(true)],
    }),
  );

  assert.equal(report.firstRun, false, "the row exists, so this install has been touched");
  assert.equal(report.next, "provider");
  assert.equal(check(report, "provider").ok, false);
  assert.match(check(report, "provider").detail, /a disabled row does not count/);
});

test("a library row alone ends the first run and makes the library check ok", () => {
  const report = routes.setupReport(stateFrom({ libraryEntries: 3 }));

  assert.equal(report.firstRun, false);
  assert.equal(check(report, "library").ok, true);
  assert.match(check(report, "library").detail, /^3 library rows/);
  assert.equal(report.next, "roots");
});

test("GET /api/setup answers the injected report", async () => {
  deps = {
    state: stateFrom({ downloadRoot: "/downloads", libraryRoot: "/library", clients: [row(true)] }),
  };

  const answer = await request("/api/setup");
  assert.equal(answer.status, 200);

  const body = answer.body as SetupReport;
  assert.equal(body.firstRun, false);
  assert.equal(body.next, "site");
  assert.equal(body.ready, false);
  assert.equal(body.checks.length, 5);
  assert.deepEqual(
    body.checks.map((entry) => entry.id),
    ["roots", "provider", "site", "library", "lookups"],
  );
});

test("the route is GET only and names the verb it allows", async () => {
  const answer = await request("/api/setup", { method: "POST" });

  assert.equal(answer.status, 405);
  assert.equal(answer.headers.get("allow"), "GET");
  assert.match((answer.body as ErrorPayload).error.message, /POST is not allowed/);
});

test("an unknown sub-route is a 404, and another module's path is not ours", async () => {
  const unknown = await request("/api/setup/anything");
  assert.equal(unknown.status, 404);

  const foreign = await request("/api/settings");
  assert.equal(foreign.status, 404);
  assert.equal((foreign.body as ErrorPayload).error.message, "not ours");
});
