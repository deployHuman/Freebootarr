/**
 * The definition interpreter: what a document may say, and what it may not do.
 *
 * Two halves. The **validator** tests are about admission — every refusal code
 * exists because the alternative is an interpreter that guesses, so each one is
 * exercised. The **interpreter** tests go through a fake `fetch`, so they assert
 * the request the definition caused (method, path, headers) and then the releases
 * that came back from a fixed document.
 *
 * The security-shaped assertions are the ones worth reading: a definition cannot
 * reach plaintext, cannot leave its base with `..`, cannot name an unknown
 * variable, cannot own a header the client owns, cannot build a request from a
 * caller-supplied category, and cannot make a second request.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DefinitionIndexer, definitionGrabLink } from "../src/indexers/definition/adapter.js";
import { readField, parseDefinitionPath, parseSizeText, parseDateText } from "../src/indexers/definition/path.js";
import {
  definitionStatus,
  getDefinition,
  listDefinitions,
  removeDefinition,
  saveDefinition,
} from "../src/indexers/definition/store.js";
import { readFileSync, readdirSync } from "node:fs";
import { isRecord } from "../src/json.js";
import { validateDefinition } from "../src/indexers/definition/validate.js";
import { CATEGORY_TREE } from "../src/indexers/categories.js";
import { at } from "./support-at.js";
import { instantiateProvider } from "../src/registry/instantiate.js";
import { implementationFor, listImplementations } from "../src/registry/implementations.js";
import {
  ProviderRegistryError,
  type ProviderView,
  type ProviderWithSecrets,
} from "../src/registry/types.js";
import type { IndexerDefinition } from "../src/indexers/definition/types.js";
import { CONFIG } from "../src/config/index.js";

/** A minimal valid document; each test overrides the part it is about. */
function document(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: "example-json",
    name: "Example JSON",
    protocol: "torrent",
    privacy: "public",
    baseUrl: "https://api.example.test/v1",
    capabilities: {
      modes: { search: true, movie: true },
      defaultLimit: 20,
      maxLimit: 100,
      categories: [2000, 2040],
    },
    request: {
      path: "/search?q={query}&limit={limit}&cat={categories}",
      headers: { "x-api-version": "2" },
    },
    categories: [
      { canonical: 2000, site: "movies" },
      { canonical: 2040, site: "movies-hd" },
    ],
    rows: {
      at: "data.results",
      fields: {
        title: { path: "name" },
        downloadUrl: { path: "links.download" },
        infoUrl: { path: "links.page" },
        guid: { path: "id" },
        size: { path: "size", transform: "size" },
        publishedAt: { path: "uploaded", transform: "date", format: "unix" },
        category: { path: "cat" },
        seeders: { path: "seeders" },
      },
    },
    ...overrides,
  };
}

function accepted(overrides: Record<string, unknown> = {}): IndexerDefinition {
  const result = validateDefinition(document(overrides));
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  return result.definition;
}

function refusalCodes(overrides: Record<string, unknown>): readonly string[] {
  const result = validateDefinition(document(overrides));
  assert.equal(result.ok, false, "expected a refusal");
  if (result.ok) return [];
  return result.errors.map((error) => error.code);
}

/** A fetch that answers one fixed document and records what it was asked for. */
function reader(payload: unknown, options: { status?: number } = {}) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  // Annotated rather than cast: the object literal's `fetch` key would otherwise
  // be inferred from its own initializer (`TS7022`).
  const fake: typeof globalThis.fetch = async (input, init) => {
    calls.push({ url: inputUrl(input), init });
    return new Response(JSON.stringify(payload), {
      status: options.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fake, calls };
}

function inputUrl(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

const PAGE = {
  data: {
    results: [
      {
        id: "abc",
        name: "The Film 2026 1080p",
        links: { download: "/d/abc.torrent", page: "/t/abc" },
        size: "1.5 GB",
        uploaded: 1_767_225_600,
        cat: "movies-hd",
        seeders: 12,
      },
      { id: "broken" },
      { id: "rel", name: "Relative Link", links: { download: "/d/rel.torrent" } },
    ],
  },
};

// ---------------------------------------------------------------- validation

test("the documented example document is accepted", () => {
  const definition = accepted();
  assert.equal(definition.id, "example-json");
  assert.equal(definition.baseUrl, "https://api.example.test/v1");
  assert.deepEqual(definition.capabilities.categories, [2000, 2040]);
});

test("a definition cannot reach plaintext, credentials or a fragment", () => {
  for (const bad of [
    "http://api.example.test",
    "https://user:pass@api.example.test",
    "https://api.example.test/?key=1",
    "https://api.example.test/#x",
    "not-a-url",
  ]) {
    assert.deepEqual(refusalCodes({ baseUrl: bad }), ["bad-base-url"], bad);
  }
});

test("an unknown schema version is refused rather than interpreted", () => {
  // Version 2 is this build's HTML schema, so the refusal moves to what is
  // genuinely unknown: a number no interpreter claims, or a string.
  assert.deepEqual(refusalCodes({ version: 3 }), ["unknown-version"]);
  assert.deepEqual(refusalCodes({ version: "1" }), ["unknown-version"]);
});

test("an id must be a slug, because it is also a file name", () => {
  // `x`.repeat(65) is 65 characters: over the bound, and `text()` refuses it with
  // `bad-field` before the slug rule is ever reached — same refusal list position,
  // different code. Both are refusals; only the code differs.
  for (const bad of ["../escape", "Upper", "a", "has space"]) {
    assert.ok(refusalCodes({ id: bad }).includes("bad-id"), bad);
  }
  assert.deepEqual(refusalCodes({ id: "x".repeat(65) }), ["bad-field"], "over the length bound");
});

test("a request path may not be absolute, may not climb out, and may not name an unknown variable", () => {
  assert.deepEqual(refusalCodes({ request: { path: "https://evil.test/x" } }), ["bad-path"]);
  assert.deepEqual(refusalCodes({ request: { path: "/a/../../secret" } }), ["bad-path"]);
  assert.deepEqual(refusalCodes({ request: { path: "/x?q={query}&t={token}" } }), ["bad-variable"]);
  assert.deepEqual(refusalCodes({ request: { path: "/x?q={query" } }), ["bad-variable"]);
});

test("a definition may not own a header the HTTP client owns", () => {
  const codes = refusalCodes({ request: { path: "/x", headers: { host: "evil.test" } } });
  assert.deepEqual(codes, ["bad-header"]);
  const injected = refusalCodes({ request: { path: "/x", headers: { accept: "a\r\nb: c" } } });
  assert.deepEqual(injected, ["bad-header"]);
});

test("a transform must be from the closed list, and a regex must compile", () => {
  const bad = (fields: Record<string, unknown>) => ({
    rows: { at: "data.results", fields: { title: { path: "name" }, downloadUrl: { path: "d" }, ...fields } },
  });
  assert.deepEqual(refusalCodes(bad({ size: { path: "s", transform: "eval" } })), ["bad-transform"]);
  assert.deepEqual(refusalCodes(bad({ size: { path: "s", transform: "regex", pattern: "([" } })), ["bad-regex"]);
  assert.deepEqual(refusalCodes(bad({ size: { path: "s", transform: "regex" } })), ["bad-field"]);
  assert.deepEqual(refusalCodes(bad({ size: { path: "s", pattern: "x" } })), ["bad-field"]);
  assert.deepEqual(refusalCodes(bad({ size: { path: "s", transform: "date", format: "%Y" } })), ["bad-date-format"]);
});

test("a field path is dotted names and indexes only", () => {
  for (const bad of ["a[]", "a[-1]", "a['x']", "a..b", "a[0", "$.a", "a.b.c.d.e.f.g.h.i"]) {
    const result = validateDefinition(
      document({ rows: { at: "data.results", fields: { title: { path: bad }, downloadUrl: { path: "d" } } } }),
    );
    assert.equal(result.ok, false, bad);
  }
  assert.notEqual(parseDefinitionPath("items[0].links.download"), null);
});

test("a definition with no usable link and no search mode is refused", () => {
  const noLink = validateDefinition(
    document({ rows: { at: "data.results", fields: { title: { path: "name" } } } }),
  );
  assert.equal(noLink.ok, false);
  assert.deepEqual(refusalCodes({ capabilities: { modes: { movie: true }, defaultLimit: 1, maxLimit: 1, categories: [] } }), [
    "no-modes",
  ]);
});

test("limits must be sane relative to each other", () => {
  const codes = refusalCodes({
    capabilities: { modes: { search: true }, defaultLimit: 500, maxLimit: 10, categories: [] },
  });
  assert.deepEqual(codes, ["bad-limits"]);
});

// ------------------------------------------------------------------- reading

test("the size and date readers are total and strict", () => {
  assert.equal(parseSizeText("1.5 GB"), 1_610_612_736);
  assert.equal(parseSizeText("900 KiB"), 921_600);
  assert.equal(parseSizeText("nonsense"), null);
  assert.equal(parseSizeText("-1 GB"), null);
  assert.equal(parseDateText("2026-02-31", "ymd"), null, "a rollover is not a date");
  assert.equal(parseDateText("2026-02-28", "ymd"), "2026-02-28T00:00:00.000Z");
  assert.equal(parseDateText("1767225600", "unix"), "2026-01-01T00:00:00.000Z");
  assert.equal(parseDateText("Thu, 01 Jan 2026 00:00:00 GMT", "rfc2822"), "2026-01-01T00:00:00.000Z");
  assert.equal(parseDateText("yesterday", "iso"), null);
});

test("a field falls back only when the value is missing or empty", () => {
  const field = { path: "a.b", fallback: "x" };
  assert.equal(readField({ a: { b: "value" } }, field), "value");
  assert.equal(readField({ a: { b: "" } }, field), "x");
  assert.equal(readField({ a: {} }, field), "x");
  assert.equal(readField({ a: { b: "value" } }, { path: "a.b", transform: "fold" }), "value");
  assert.equal(readField({ a: { b: "Björk" } }, { path: "a.b", transform: "fold" }), "bjork");
});

// --------------------------------------------------------------- interpreter

test("a search builds one GET from the definition and maps the rows", async () => {
  const fake = reader(PAGE);
  const indexer = new DefinitionIndexer(accepted(), { fetch: fake.fetch });

  const releases = await indexer.search({ kind: "movie", query: "the film", limit: 10, categories: [2040] });

  assert.equal(fake.calls.length, 1, "exactly one request");
  const call = at(fake.calls, 0);
  const url = new URL(call.url);
  assert.equal(call.init?.method ?? "GET", "GET");
  assert.equal(url.origin, "https://api.example.test");
  assert.equal(url.pathname, "/v1/search");
  assert.equal(url.searchParams.get("q"), "the film");
  assert.equal(url.searchParams.get("limit"), "10");
  assert.equal(url.searchParams.get("cat"), "movies-hd", "the caller's canonical id became the site's own");
  const headers = new Headers(call.init?.headers);
  assert.equal(headers.get("x-api-version"), "2", "a declared header is sent");

  // Two of three rows map: the bare `{ id }` has no title and no link.
  assert.equal(releases.length, 2);
  const [first] = releases;
  assert.equal(first?.id, "abc");
  assert.equal(first?.title, "The Film 2026 1080p");
  assert.equal(first?.sizeBytes, 1_610_612_736);
  assert.equal(first?.publishedAt, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(first?.categories, [2040], "the site's category maps back to ours");
  assert.equal(first?.downloadUrl, "https://api.example.test/d/abc.torrent");
  assert.equal(first?.seeders, 12);
  assert.equal(first?.protocol, "torrent");

  const diagnostics = indexer.lastSearch();
  assert.ok(diagnostics !== null);
  assert.equal(diagnostics.rows, 3);
  assert.deepEqual(diagnostics.skipped, [{ index: 1, reason: "rows.fields.title did not resolve to a title" }]);
});

test("a relative link is resolved against the definition's base, never the caller's origin", async () => {
  const fake = reader(PAGE);
  const indexer = new DefinitionIndexer(accepted(), { fetch: fake.fetch });
  const releases = await indexer.search({ kind: "movie", query: "x" });
  const relative = releases.find((release) => release.title === "Relative Link");
  assert.equal(relative?.downloadUrl, "https://api.example.test/d/rel.torrent");
});

test("a mode the definition does not declare is refused before any request", async () => {
  const fake = reader(PAGE);
  const indexer = new DefinitionIndexer(accepted(), { fetch: fake.fetch });
  await assert.rejects(
    indexer.search({ kind: "tv", query: "x" }),
    (error: unknown) => (error as { kind?: string }).kind === "unsupported",
  );
  assert.equal(fake.calls.length, 0, "no network call for a mode it does not have");
});

test("the row walk is capped by the definition's own ceiling", async () => {
  const rows = Array.from({ length: 500 }, (_, index) => ({
    id: String(index),
    name: `Row ${index}`,
    links: { download: `/d/${index}` },
  }));
  const fake = reader({ data: { results: rows } });
  const indexer = new DefinitionIndexer(
    accepted({ capabilities: { modes: { search: true, movie: true }, defaultLimit: 5, maxLimit: 7, categories: [2000] } }),
    { fetch: fake.fetch },
  );

  const releases = await indexer.search({ kind: "movie", query: "x", limit: 100 });
  assert.equal(releases.length, 7, "the declared maxLimit wins over the caller's wish");
  const diagnostics = indexer.lastSearch();
  assert.ok(diagnostics !== null);
  assert.equal(diagnostics.rows, 500);
  assert.ok(diagnostics.truncated > 0);
});

test("resolve refuses a definition that declares no download link", async () => {
  const fake = reader(PAGE);
  const base = document();
  const rows = base.rows as { at: string; fields: Record<string, unknown> };
  const fields = { ...rows.fields };
  delete fields.downloadUrl;
  const indexer = new DefinitionIndexer(accepted({ rows: { ...rows, fields } }), {
    fetch: fake.fetch,
  });

  await assert.rejects(
    indexer.resolve("/d/x.torrent"),
    (error: unknown) => (error as { kind?: string }).kind === "unsupported",
  );
  assert.equal(fake.calls.length, 0, "nothing is fetched when the definition has no download link");
});

test("a grab can hand the client the release's own link when no payload was resolved", () => {
  assert.equal(
    definitionGrabLink({ downloadUrl: "https://api.example.test/d/abc.torrent" }),
    "https://api.example.test/d/abc.torrent",
  );
  assert.throws(
    () => definitionGrabLink({ downloadUrl: "  " }),
    (error: unknown) => (error as { kind?: string }).kind === "invalid-response",
  );
});

test("a provider names the instance while the diagnostics keep the definition id", async () => {
  const fake = reader(PAGE);
  const indexer = new DefinitionIndexer(accepted(), {
    fetch: fake.fetch,
    id: "provider-row",
    name: "Provider row",
  });
  assert.equal(indexer.id, "provider-row");
  assert.equal(indexer.name, "Provider row");
  await indexer.search({ kind: "movie", query: "x" });
  assert.equal(indexer.lastSearch()?.definitionId, "example-json");
});

test("capabilities report the declared shape, and pagination is none", async () => {
  const indexer = new DefinitionIndexer(accepted());
  const capabilities = await indexer.capabilities();
  assert.deepEqual(capabilities.modes, { search: true, tv: false, movie: true, music: false });
  assert.deepEqual(capabilities.limits, { default: 20, max: 100 });
  assert.equal(capabilities.pagination, "none");
});

test("a declared pacing is bounded by the configured ceiling, and refused above it", () => {
  // The operator's setting is the authority on how fast this install may hit a
  // site, so a definition that asks for more is a refusal rather than a silent
  // slowdown. The adapter clamps anyway, for a document loaded from an older file.
  assert.deepEqual(refusalCodes({ requestDelayMs: 10_000_000 }), ["bad-delay"]);

  const paced = new DefinitionIndexer(accepted({ requestDelayMs: 1_500 }));
  assert.equal(paced.requestDelayMs, 1_500);

  const unbounded = accepted();
  const noPace = new DefinitionIndexer(unbounded);
  assert.equal(noPace.requestDelayMs, CONFIG.indexer.requestDelayMs.default);
});

// --------------------------------------------------------------------- store

test("the store validates on the way in and on the way out", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-defs-"));
  try {
    const saved = saveDefinition(document(), { directory });
    assert.equal(saved.ok, true);
    assert.equal(getDefinition("example-json", { directory }).ok, true);

    const refused = saveDefinition(document({ baseUrl: "http://plain.test" }), { directory });
    assert.equal(refused.ok, false, "an invalid definition is never written");

    // A hand-edited file that no longer validates is reported, not silently kept.
    fs.writeFileSync(path.join(directory, "broken.json"), '{"version":1}', "utf8");
    const listing = listDefinitions({ directory });
    assert.equal(listing.definitions.length, 1);
    assert.equal(listing.broken.length, 1);
    assert.equal(listing.broken[0]?.file.endsWith("broken.json"), true);
    assert.ok((listing.broken[0]?.errors.length ?? 0) > 0);

    assert.equal(removeDefinition("example-json", { directory }), true);
    assert.equal(removeDefinition("example-json", { directory }), false);
    assert.deepEqual(listDefinitions({ directory }).definitions, []);
    assert.equal(getDefinition("../escape", { directory }).ok, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a stored definition round-trips as its validated shape, with no extra properties", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-defs-"));
  try {
    saveDefinition(document({ smuggled: "value" }), { directory });
    const read = getDefinition("example-json", { directory });
    if (!read.ok) assert.fail(JSON.stringify(read.errors));
    assert.equal((read.definition as unknown as Record<string, unknown>).smuggled, undefined);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------- as a provider

function providerNaming(settings: Record<string, unknown>): ProviderWithSecrets {
  const stamp = new Date(0).toISOString();
  const record: ProviderView = {
    id: "stub-provider",
    kind: "site",
    implementation: "definition",
    name: "Stub provider",
    enabled: true,
    archived: false,
    settings,
    available: true,
    unavailableReason: null,
    secrets: {},
    hasSecrets: false,
    createdAt: stamp,
    updatedAt: stamp,
    archivedAt: null,
  };
  return { record, secrets: {} };
}

/** Run `body` with the definition store pointed at a fresh state directory. */
async function withStateDirectory(
  body: (directory: string) => Promise<void> | void,
): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-defs-"));
  const previous = process.env.OVERTURE_STATE_DIR;
  process.env.OVERTURE_STATE_DIR = directory;
  try {
    await body(directory);
  } finally {
    if (previous === undefined) delete process.env.OVERTURE_STATE_DIR;
    else process.env.OVERTURE_STATE_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("the definition implementation is listed with the one field a row supplies", () => {
  const descriptor = implementationFor("site", "definition");
  assert.ok(descriptor !== null);
  assert.equal(descriptor.adapter, "definition");
  assert.equal(descriptor.available, true);
  assert.deepEqual(descriptor.settings.map((spec) => spec.field), ["definitionId"]);
  assert.equal(at(descriptor.settings, 0).required, true);
  assert.equal(at(descriptor.settings, 0).kind, "text");
  assert.deepEqual(
    descriptor.secrets.map((spec) => spec.field),
    ["username", "password", "twoFactor", "apiKey"],
    "a login a definition declares is filled from three optional secrets",
  );
  assert.equal(
    descriptor.secrets.every((spec) => !spec.required),
    true,
    "a definition without a login stores none of them",
  );
  assert.equal(descriptor.requiresDefinition, false, "the definition is stored, not missing");
});

test("the registry builds the adapter from the stored definition, under the provider's id", async () => {
  await withStateDirectory(async () => {
    assert.equal(saveDefinition(document()).ok, true);
    const fake = reader(PAGE);

    const built = instantiateProvider(providerNaming({ definitionId: "example-json" }), {
      fetch: fake.fetch,
    });
    if (built.kind !== "indexer") assert.fail("a definition row built a download client");

    assert.equal(built.indexer.id, "stub-provider");
    assert.equal(built.indexer.name, "Stub provider");
    assert.equal(built.indexer.protocol, "torrent", "the document decides the protocol");
    assert.equal(built.indexer.privacy, "public");

    const releases = await built.indexer.search({ kind: "movie", query: "x" });
    assert.equal(releases.length, 2);
    assert.equal(new URL(at(fake.calls, 0).url).origin, "https://api.example.test");
  });
});

test("a provider naming no stored definition, or a broken one, is refused", async () => {
  await withStateDirectory((directory) => {
    const capture = (settings: Record<string, unknown>): unknown => {
      try {
        instantiateProvider(providerNaming(settings));
        return null;
      } catch (error) {
        return error;
      }
    };

    const missing = capture({ definitionId: "not-stored" });
    assert.ok(missing instanceof ProviderRegistryError);
    assert.equal(missing.code, "invalid-config");
    assert.equal(missing.details.field, "settings.definitionId");

    fs.mkdirSync(path.join(directory, "definitions"), { recursive: true });
    fs.writeFileSync(path.join(directory, "definitions", "broken.json"), '{"version":1}', "utf8");
    const broken = capture({ definitionId: "broken" });
    assert.ok(broken instanceof ProviderRegistryError);
    assert.equal(broken.code, "invalid-config");
    assert.match(broken.message, /does not validate/);
  });
});

test("the presence check separates missing from unreadable, and loads a valid document", async () => {
  await withStateDirectory(() => {
    assert.deepEqual(definitionStatus("example-json"), { state: "missing" });
    assert.equal(saveDefinition(document()).ok, true);
    assert.deepEqual(definitionStatus("example-json"), { state: "ok" });
    assert.deepEqual(definitionStatus("../escape"), { state: "missing" });
    assert.equal(removeDefinition("example-json"), true);
    assert.deepEqual(definitionStatus("example-json"), { state: "missing" });
  });
});


// ------------------------------------------------------------- HTML (version 2)

/** A version-2 document: the same shape, read from a page instead of JSON. */
function htmlDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    response: "html",
    id: "example-html",
    name: "Example HTML",
    protocol: "torrent",
    privacy: "private",
    baseUrl: "https://tracker.example.test",
    capabilities: {
      modes: { search: true, tv: true },
      defaultLimit: 20,
      maxLimit: 100,
      categories: [5000, 5040],
    },
    request: { path: "/torrents/browse/index/query/{query}" },
    categories: [
      { canonical: 5000, site: "TV" },
      { canonical: 5040, site: "TV HD" },
    ],
    rows: {
      selector: "table#torrenttable > tbody tr",
      fields: {
        title: { selector: "td.name a", attr: "title" },
        infoUrl: { selector: "td.name a", attr: "href" },
        downloadUrl: { selector: "a.dl", attr: "href" },
        size: { selector: "td.size", transform: "size" },
        publishedAt: { selector: "td.added", transform: "date", format: "ymd" },
        category: { selector: "td.cat" },
        seeders: { selector: "td.seeds", transform: "number" },
      },
    },
    ...overrides,
  };
}

const RESULTS_HTML = `<!doctype html>
<html><body>
<table id="torrenttable"><tbody>
  <tr class="odd">
    <td class="name"><a href="/torrent/1/Show" title="Show.S01E02.1080p">Show.S01E02.1080p</a></td>
    <td class="size">1.2 GB</td>
    <td class="added">2026-01-02</td>
    <td class="cat">TV HD</td>
    <td class="seeds"><span>42</span></td>
    <td><a class="dl" href="/rss/download/1/pass.torrent">dl</a></td>
  </tr>
  <tr class="even">
    <td class="name"><a href="/torrent/2/Other" title="Other.2023.720p">Other.2023.720p</a></td>
    <td class="size">700 MB</td>
    <td class="added">2026-01-03</td>
    <td class="cat">TV</td>
    <td class="seeds">7</td>
    <td><a class="dl" href="/rss/download/2/pass.torrent">dl</a></td>
  </tr>
  <tr class="broken"><td class="name">no link here</td></tr>
</tbody></table>
</body></html>`;

function htmlReader(payload: string) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fake: typeof globalThis.fetch = async (input, init) => {
    calls.push({ url: inputUrl(input), init });
    return new Response(payload, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  };
  return { fetch: fake, calls };
}

function acceptedHtml(overrides: Record<string, unknown> = {}): IndexerDefinition {
  const result = validateDefinition(htmlDocument(overrides));
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  return result.definition;
}

test("an HTML definition reads cells by selector and attributes by name", async () => {
  const fake = htmlReader(RESULTS_HTML);
  const indexer = new DefinitionIndexer(acceptedHtml(), { fetch: fake.fetch });

  const releases = await indexer.search({ kind: "tv", query: "show", limit: 10 });

  assert.equal(fake.calls.length, 1, "exactly one request");
  const call = at(fake.calls, 0);
  const url = new URL(call.url);
  assert.equal(url.pathname, "/torrents/browse/index/query/show");
  const headers = new Headers(call.init?.headers);
  assert.match(headers.get("accept") ?? "", /text\/html/, "the page is asked for as HTML");

  // The third row has no link, so it is skipped with a reason rather than mapped.
  assert.equal(releases.length, 2);
  const [first, second] = releases;
  assert.equal(first?.title, "Show.S01E02.1080p", "the anchor's title attribute is the title");
  assert.equal(first?.sizeBytes, 1_288_490_189);
  assert.equal(first?.publishedAt, "2026-01-02T00:00:00.000Z");
  assert.deepEqual(first?.categories, [5040], "the cell's label maps back to our canonical id");
  assert.equal(first?.indexerCategories?.[0], "TV HD");
  assert.equal(first?.seeders, 42);
  assert.equal(
    first?.downloadUrl,
    "https://tracker.example.test/rss/download/1/pass.torrent",
    "the href is made absolute against the definition's base",
  );
  assert.equal(first?.infoUrl, "https://tracker.example.test/torrent/1/Show");
  assert.equal(second?.seeders, 7);

  const diagnostics = indexer.lastSearch();
  assert.ok(diagnostics !== null);
  assert.equal(diagnostics.rows, 3);
  // The broken row has a name cell but no link inside it, so the title field —
  // which reads the anchor's `title` attribute — is what refuses it first.
  assert.deepEqual(diagnostics.skipped, [
    { index: 2, reason: "rows.fields.title did not resolve to a title" },
  ]);
});

test("a version-2 document must use the field shape its response mode reads", () => {
  // A version-2 document that names no response is a JSON document, unchanged.
  accepted({ version: 2 });

  // An HTML document cannot walk rows.at, and its fields cannot name a path.
  const atInHtml = refusalCodes({ version: 2, response: "html" });
  assert.ok(atInHtml.includes("bad-rows-path"), "rows.at is a JSON row walk");
  assert.equal(atInHtml.filter((code) => code === "bad-field").length, 2, "each path is an HTML field refusal");

  // A JSON document cannot name a row selector.
  const selectorInJson = refusalCodes({
    version: 2,
    rows: {
      selector: "table tr",
      fields: { title: { path: "name" }, infoUrl: { path: "url" } },
    },
  });
  assert.deepEqual(selectorInJson, ["bad-rows-path"], "rows.selector is an HTML row walk");

  // A field may not name both, and the selector wins the refusal's field name.
  const both = refusalCodes({
    version: 2,
    response: "html",
    rows: {
      selector: "table tr",
      fields: { title: { selector: "td", path: "name" }, infoUrl: { selector: "a", attr: "href" } },
    },
  });
  assert.deepEqual(both, ["bad-field"], "a field may not name both");
});

test("a selector the reader does not understand is refused when the document loads", () => {
  const codes = (selector: string) =>
    refusalCodes({ version: 2, response: "html", rows: { ...(htmlDocument().rows as object), selector } });
  assert.ok(codes("tr:nth-child(2)").includes("bad-selector"), "a pseudo-class");
  assert.ok(codes("table rows td + td").includes("bad-selector"), "a sibling combinator");
  assert.ok(codes("*").includes("bad-selector"), "the universal selector");

  const supported = validateDefinition({
    ...htmlDocument(),
    rows: { ...(htmlDocument().rows as object), selector: "table#torrenttable > tbody tr" },
  });
  assert.equal(supported.ok, true, "the subset the reader does support stays valid");
});

test("a version-1 document cannot opt into HTML", () => {
  assert.deepEqual(refusalCodes({ response: "html" }), ["bad-response"]);
  assert.deepEqual(refusalCodes({ response: "json" }), ["bad-response"]);

  const htmlAsVersionOne = { ...htmlDocument(), version: 1 };
  const refused = validateDefinition(htmlAsVersionOne);
  assert.equal(refused.ok, false, "the older schema stays exactly as strict as it was");
  if (!refused.ok) {
    assert.ok(refused.errors.some((error) => error.code === "bad-response"));
  }
});

test("an HTML definition's test() only proves the page answers", async () => {
  const empty = htmlReader("<html><body><table id=\"torrenttable\"><tbody></tbody></table></body></html>");
  const indexer = new DefinitionIndexer(acceptedHtml(), { fetch: empty.fetch });
  await indexer.test();
  assert.equal(empty.calls.length, 1, "a test asks the site once");

  const broken = htmlReader("<html><body>not the page</body></html>");
  const other = new DefinitionIndexer(acceptedHtml(), { fetch: broken.fetch });
  await other.test();
  assert.equal(broken.calls.length, 1, "an empty result is a legitimate answer, not a failed test");
});

// ------------------------------------------------------- login and templates

/** A site that answers only with the session cookie its login handed out. */
function site(options: { refuse?: boolean } = {}) {
  const calls: { method: string; path: string; cookie: string; body: string }[] = [];
  const fake: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(inputUrl(input));
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      cookie: headers.get("cookie") ?? "",
      body: typeof init?.body === "string" ? init.body : "",
    });

    if (url.pathname === "/user/account/login/") {
      if ((init?.method ?? "GET") === "GET") {
        return new Response("<html><body><form name=\"login-form\"></form></body></html>", {
          status: 200,
          headers: { "content-type": "text/html", "set-cookie": "pre=1; Path=/" },
        });
      }
      if (options.refuse === true) {
        return new Response('<html><body><p class="text-danger">Invalid username or password</p></body></html>', {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("", {
        status: 302,
        headers: { location: "/", "set-cookie": "sid=abc; Path=/; HttpOnly" },
      });
    }

    // Every other path is the search, and it only answers a signed-in request.
    if (!headers.get("cookie")?.includes("sid=abc")) {
      return new Response("login required", { status: 401 });
    }
    return new Response(
      JSON.stringify({
        torrentList: [
          { fid: 41, filename: "Show.S01E02.1080p.torrent", name: "Show.S01E02.1080p", size: 1288490189, seeders: 12, categoryID: 32 },
        ],
        numFound: 1,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  return { fetch: fake, calls };
}

function loginDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    id: "example-site",
    name: "Example Site",
    protocol: "torrent",
    privacy: "private",
    baseUrl: "https://tracker.example.test/",
    auth: {
      path: "/user/account/login/",
      fields: { username: "username", password: "password", alt2FAToken: "twoFactor" },
      failureSelector: "p.text-danger",
    },
    capabilities: { modes: { search: true, tv: true }, defaultLimit: 50, maxLimit: 100, categories: [5040] },
    request: { path: "/torrents/browse/list/exact/1/query/{query}/orderby/added/order/desc" },
    categories: [{ canonical: 5040, site: "32" }],
    rows: {
      at: "torrentList",
      fields: {
        title: { path: "name" },
        infoUrl: { template: "/torrent/{fid}" },
        downloadUrl: { template: "/download/{fid}/{filename}" },
        size: { path: "size", transform: "size" },
        category: { path: "categoryID" },
        seeders: { path: "seeders" },
      },
    },
    ...overrides,
  };
}

test("a definition that logs in sends the form once and reuses the session cookie", async () => {
  const fake = site();
  const result = validateDefinition(loginDocument());
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  const indexer = new DefinitionIndexer(result.definition, {
    fetch: fake.fetch,
    credentials: { username: "person", password: "secret-value", twoFactor: "123456" },
  });

  const first = await indexer.search({ kind: "tv", query: "show", limit: 10 });
  const second = await indexer.search({ kind: "tv", query: "show", limit: 10 });

  const loginPosts = fake.calls.filter((call) => call.method === "POST");
  assert.equal(loginPosts.length, 1, "the session is established once and reused");
  const post = at(loginPosts, 0);
  const form = new URLSearchParams(post.body);
  assert.equal(form.get("username"), "person");
  assert.equal(form.get("password"), "secret-value");
  assert.equal(form.get("alt2FAToken"), "123456", "the site's field name gets our twoFactor credential");

  const searches = fake.calls.filter((call) => call.path.startsWith("/torrents/browse/list/"));
  assert.equal(searches.length, 2);
  for (const call of searches) {
    assert.match(call.cookie, /sid=abc/, "every search carries the session cookie");
    assert.match(call.cookie, /pre=1/, "and the cookie the login page set first");
  }

  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  const [release] = first;
  assert.equal(release?.title, "Show.S01E02.1080p");
  assert.equal(release?.sizeBytes, 1_288_490_189);
  assert.deepEqual(release?.categories, [5040]);
  assert.equal(release?.seeders, 12);
  assert.equal(
    release?.downloadUrl,
    "https://tracker.example.test/download/41/Show.S01E02.1080p.torrent",
    "the template fills two row keys into one link",
  );
  assert.equal(release?.infoUrl, "https://tracker.example.test/torrent/41");
});

test("a refused credential is an auth error that names the site, not a silent empty search", async () => {
  const fake = site({ refuse: true });
  const result = validateDefinition(loginDocument());
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  const indexer = new DefinitionIndexer(result.definition, {
    fetch: fake.fetch,
    credentials: { username: "person", password: "wrong" },
  });

  await assert.rejects(
    indexer.search({ kind: "tv", query: "show" }),
    (error: unknown) =>
      (error as { kind?: string }).kind === "auth" &&
      /refused the login: Invalid username or password/.test((error as Error).message),
  );
  assert.equal(fake.calls.filter((call) => call.method === "POST").length, 1, "no retry loop on a refusal");
});

test("a login with no stored credential says which one is missing", async () => {
  const fake = site();
  const result = validateDefinition(loginDocument());
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  const indexer = new DefinitionIndexer(result.definition, {
    fetch: fake.fetch,
    credentials: { username: "person" },
  });
  await assert.rejects(
    indexer.search({ kind: "tv", query: "show" }),
    (error: unknown) =>
      (error as { kind?: string }).kind === "auth" &&
      /needs a password to log in/.test((error as Error).message),
  );
  assert.equal(fake.calls.length, 0, "nothing is sent without the credential the form needs");
});

test("resolve fetches a payload with the login session and classifies a gone or HTML answer", async () => {
  const torrent = new TextEncoder().encode("d8:announce13:http://tracker");
  const calls: { path: string; cookie: string }[] = [];
  const fake: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(inputUrl(input));
    const headers = new Headers(init?.headers);
    calls.push({ path: url.pathname, cookie: headers.get("cookie") ?? "" });

    if (url.pathname === "/user/account/login/") {
      if ((init?.method ?? "GET") === "GET") {
        return new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "text/html", "set-cookie": "pre=1; Path=/" },
        });
      }
      return new Response("", {
        status: 302,
        headers: { location: "/", "set-cookie": "sid=abc; Path=/; HttpOnly" },
      });
    }
    if (url.pathname === "/download/41/show.torrent") {
      if (!headers.get("cookie")?.includes("sid=abc")) {
        return new Response("login required", { status: 401 });
      }
      return new Response(torrent, {
        status: 200,
        headers: { "content-type": "application/x-bittorrent" },
      });
    }
    if (url.pathname === "/download/404/show.torrent") {
      return new Response("gone", { status: 404 });
    }
    if (url.pathname === "/download/html/show.torrent") {
      return new Response("<html><body>error</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const result = validateDefinition(loginDocument());
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  const indexer = new DefinitionIndexer(result.definition, {
    fetch: fake,
    credentials: { username: "person", password: "secret" },
  });

  const payload = await indexer.resolve(
    "https://tracker.example.test/download/41/show.torrent",
  );
  assert.equal(payload.kind, "torrent");
  assert.deepEqual([...payload.bytes], [...torrent]);
  assert.match(
    calls.find((call) => call.path === "/download/41/show.torrent")?.cookie ?? "",
    /sid=abc/,
    "the download carries the session the login established",
  );

  await assert.rejects(
    indexer.resolve("https://tracker.example.test/download/404/show.torrent"),
    (error: unknown) => (error as { kind?: string }).kind === "gone",
  );
  await assert.rejects(
    indexer.resolve("https://tracker.example.test/download/html/show.torrent"),
    (error: unknown) => (error as { kind?: string }).kind === "invalid-response",
  );
});

test("auth and template are version-2 shapes, and a bad one is refused", () => {
  assert.ok(
    refusalCodes({ auth: { path: "login", fields: { u: "username" } } }).includes("bad-auth"),
    "a version-1 document cannot declare a login",
  );
  const codes = (auth: Record<string, unknown>) =>
    refusalCodes({ version: 2, auth });
  assert.ok(codes({ path: "login", fields: { u: "passphrase" } }).includes("bad-auth"), "an invented credential");
  assert.ok(codes({ path: "login", fields: {} }).includes("bad-auth"), "no fields");
  assert.ok(
    codes({ path: "login", fields: { u: "username" }, failureSelector: "p:nth-child(2)" }).includes("bad-selector"),
    "a selector the reader cannot honour",
  );
  assert.ok(
    refusalCodes({ version: 2, rows: { ...(document().rows as object), fields: { ...(document().rows as { fields: object }).fields, size: { template: "no holes here" } } } }).includes("bad-template"),
    "a template with nothing to fill",
  );
  assert.ok(
    refusalCodes({ version: 2, response: "html", rows: { ...(htmlDocument().rows as object), fields: { ...(htmlDocument().rows as { fields: object }).fields, size: { template: "/{size}" } } } }).includes("bad-template"),
    "a template in an HTML document",
  );
});


test("the shipped TorrentLeech definition validates and names the flow it was authored from", () => {
  const file = new URL("../src/indexers/definitions/torrentleech.json", import.meta.url);
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(isRecord(raw));
  const result = validateDefinition(raw);
  if (!result.ok) assert.fail(JSON.stringify(result.errors));

  const definition = result.definition;
  assert.equal(definition.id, "torrentleech");
  assert.equal(definition.version, 2);
  assert.equal(definition.baseUrl, "https://www.torrentleech.org", "the stored base has no trailing slash");
  assert.equal(definition.auth?.path, "/user/account/login/");
  assert.equal(definition.auth?.fields.alt2FAToken, "twoFactor");
  assert.equal(definition.categories.length > 0, true, "the site's category ids map to ours");
  assert.equal(
    new Set(definition.categories.map((pair) => pair.canonical)).size < definition.categories.length,
    true,
    "several site ids share one canonical id, which the schema now allows",
  );
  const rows = definition.rows;
  assert.ok("at" in rows);
  assert.equal(rows.at, "torrentList", "the search answer is the site's JSON, not an HTML page");
});


test("an apiKey in the request path is filled from the secret, never stored in the document", async () => {
  const calls: string[] = [];
  const fake: typeof globalThis.fetch = async (input) => {
    calls.push(inputUrl(input));
    return new Response(JSON.stringify({ data: [{ name: "R", link: "/d/1" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const document = {
    version: 2,
    id: "example-api",
    name: "Example API",
    protocol: "torrent",
    privacy: "private",
    baseUrl: "https://api.example.test/",
    request: { path: "/api/v1/torrents?apikey={apiKey}&q={query}" },
    capabilities: { modes: { search: true }, defaultLimit: 20, maxLimit: 50, categories: [] },
    categories: [],
    rows: {
      at: "data",
      fields: { title: { path: "name" }, downloadUrl: { path: "link" } },
    },
  };
  const result = validateDefinition(document);
  if (!result.ok) assert.fail(JSON.stringify(result.errors));
  const indexer = new DefinitionIndexer(result.definition, {
    fetch: fake,
    credentials: { apiKey: "k-12345" },
  });

  await indexer.search({ kind: "text", query: "dune" });
  assert.match(at(calls, 0), /apikey=k-12345/, "the key is filled from the credential");
  assert.match(at(calls, 0), /q=dune/);
  assert.equal(
    indexer.lastSearch()?.path.includes("k-12345"),
    false,
    "the diagnostics report the template, never the filled key",
  );

  const missing = new DefinitionIndexer(result.definition, { fetch: fake });
  await assert.rejects(
    missing.search({ kind: "text", query: "dune" }),
    (error: unknown) =>
      (error as { kind?: string }).kind === "auth" &&
      /needs an API key/.test((error as Error).message),
  );
  assert.equal(calls.length, 1, "a request without its key is not sent");
});

test("every shipped site definition validates", () => {
  const directory = new URL("../src/indexers/definitions/", import.meta.url);
  const names = readdirSync(directory).filter((name) => name.endsWith(".json"));
  assert.ok(names.length > 0, "the definitions directory is not empty");
  for (const name of names) {
    const raw: unknown = JSON.parse(readFileSync(new URL(name, directory), "utf8"));
    const result = validateDefinition(raw);
    if (!result.ok) {
      assert.fail(`${name}: ${JSON.stringify(result.errors)}`);
    }
    assert.equal(result.definition.id, name.replace(/\.json$/, ""), `${name} is named for its id`);

    // Canonical ids, not newznab ids: a definition that declared 2040 would put a
    // newznab number where a canonical one belongs and every release from it
    // would be filtered out as an unknown category.
    const known = new Set(CATEGORY_TREE.map((category) => category.id));
    for (const pair of result.definition.categories) {
      assert.ok(
        known.has(pair.canonical),
        `${name}: categories[].canonical ${pair.canonical} is not a canonical id (site ${pair.site})`,
      );
    }
    for (const canonical of result.definition.capabilities.categories) {
      assert.ok(known.has(canonical), `${name}: capabilities.categories ${canonical} is not canonical`);
    }
  }
});


test("a shipped definition is a selectable implementation, with only the credential it needs", () => {
  const indexers = listImplementations("site");
  const blutopia = indexers.find((entry) => entry.id === "blutopia-api");
  assert.ok(blutopia !== undefined, "a shipped definition appears in the list");
  assert.equal(blutopia.available, true);
  assert.equal(blutopia.adapter, "definition");
  assert.deepEqual(blutopia.defaults, { definitionId: "blutopia-api" }, "the row names the document");
  assert.deepEqual(
    blutopia.secrets.map((spec) => spec.field),
    ["apiKey"],
    "an API-key site asks for a key, not a username",
  );
  assert.equal(blutopia.protocol, "torrent");
  assert.equal(blutopia.privacy, "private");

  const torrentleech = indexers.find((entry) => entry.id === "torrentleech");
  assert.ok(torrentleech !== undefined);
  assert.deepEqual(
    torrentleech.secrets.map((spec) => spec.field),
    ["username", "password", "twoFactor"],
    "a login site asks for the login, and only asks for 2FA when the form has a field for it",
  );
  assert.equal(
    indexers.filter((entry) => entry.id === "torrentleech").length,
    1,
    "the catalogue placeholder is replaced, not duplicated",
  );

  // The catalogue's placeholder for a site we ship a definition for is gone from
  // the available set only because it is the same entry upgraded in place.
  const unavailable = indexers.filter((entry) => !entry.available).map((entry) => entry.id);
  assert.equal(unavailable.includes("torrentleech"), false);
  assert.equal(unavailable.includes("1337x"), true, "a site with no shipped definition stays a placeholder");
});


test("a row created from a shipped definition builds without anything stored on disk", async () => {
  await withStateDirectory(async () => {
    const descriptor = implementationFor("site", "blutopia-api");
    assert.ok(descriptor !== null);
    assert.equal(descriptor.available, true);

    // The type picker stores the document id as a default, so a create carries it.
    const built = instantiateProvider(
      {
        record: {
          ...providerNaming({ definitionId: "blutopia-api" }).record,
          implementation: "blutopia-api",
        },
        secrets: { apiKey: "k-test" },
      },
      { fetch: reader(PAGE).fetch },
    );
    if (built.kind !== "indexer") assert.fail("a shipped definition row built a download client");
    assert.equal(built.indexer.id, "stub-provider");
    assert.equal(built.indexer.protocol, "torrent", "the shipped document decides the protocol");
    assert.equal(built.indexer.privacy, "private");
  });
});
