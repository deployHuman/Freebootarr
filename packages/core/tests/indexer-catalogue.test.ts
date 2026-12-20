import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  CATALOGUE_CATEGORIES,
  CATALOGUE_KINDS,
  CATALOGUE_MEDIA_TYPES,
  CATALOGUE_PRIVACY,
  CATALOGUE_PROTOCOLS,
  catalogue,
  filterCatalogue,
  findEntry,
  presetFor,
  searchCatalogue,
  validateCatalogue,
} from "../src/indexers/catalogue/index.js";

const DATA_FILE = fileURLToPath(
  new URL("../src/indexers/catalogue/entries.json", import.meta.url),
);

/** A valid entry; each case below overrides exactly the field under test. */
function fixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "fixture",
    name: "Fixture",
    kind: "torznab",
    protocol: "torrent",
    privacy: "public",
    mediaTypes: ["movie"],
    categories: ["movies"],
    domains: ["fixture.test"],
    ...overrides,
  };
}

/** Asserts rejection and that the message names the offending entry. */
function rejects(entry: Record<string, unknown>, id: string, pattern: RegExp): void {
  assert.throws(
    () => validateCatalogue([entry]),
    (error: unknown) => {
      assert.ok(error instanceof TypeError, "expected a TypeError");
      assert.match(error.message, pattern);
      assert.ok(
        error.message.includes(id),
        `message should name "${id}": ${error.message}`,
      );
      return true;
    },
  );
}

test("the shipped data file is a strict JSON array of at least 180 entries", () => {
  const parsed: unknown = JSON.parse(readFileSync(DATA_FILE, "utf8"));
  assert.ok(Array.isArray(parsed));
  assert.ok(parsed.length >= 180, `only ${parsed.length} entries`);
  assert.equal(validateCatalogue(parsed).length, parsed.length);
  assert.equal(catalogue().length, parsed.length);
});

test("the loaded catalogue is frozen, including each entry's lists", () => {
  assert.ok(Object.isFrozen(catalogue()));
  assert.equal(catalogue(), catalogue(), "catalogue() must return the same frozen array");
  for (const entry of catalogue()) {
    assert.ok(Object.isFrozen(entry), `${entry.id} is not frozen`);
    assert.ok(Object.isFrozen(entry.mediaTypes), `${entry.id}.mediaTypes is not frozen`);
    assert.ok(Object.isFrozen(entry.categories), `${entry.id}.categories is not frozen`);
    assert.ok(Object.isFrozen(entry.domains), `${entry.id}.domains is not frozen`);
  }
});

test("ids are unique and sorted", () => {
  const ids = catalogue().map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "ids must be unique");
  assert.deepEqual(ids, [...ids].sort(), "entries must be sorted by id");
});

test("every entry has a name, at least one media type and only known vocabulary", () => {
  for (const entry of catalogue()) {
    assert.ok(entry.name.trim().length > 0, `${entry.id} has no name`);
    assert.ok(entry.mediaTypes.length > 0, `${entry.id} has no media type`);
    assert.match(entry.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${entry.id} is not kebab-case`);
    assert.ok((CATALOGUE_KINDS as readonly string[]).includes(entry.kind));
    assert.ok((CATALOGUE_PROTOCOLS as readonly string[]).includes(entry.protocol));
    assert.ok((CATALOGUE_PRIVACY as readonly string[]).includes(entry.privacy));
    for (const mediaType of entry.mediaTypes) {
      assert.ok(
        (CATALOGUE_MEDIA_TYPES as readonly string[]).includes(mediaType),
        `${entry.id} has unknown media type ${mediaType}`,
      );
    }
    for (const category of entry.categories) {
      assert.ok(
        (CATALOGUE_CATEGORIES as readonly string[]).includes(category),
        `${entry.id} has unknown category ${category}`,
      );
    }
  }
});

test("domains are bare hosts, never URLs", () => {
  for (const entry of catalogue()) {
    for (const domain of entry.domains) {
      assert.ok(!domain.includes("://"), `${entry.id}: ${domain} carries a scheme`);
      assert.ok(!domain.includes("/"), `${entry.id}: ${domain} carries a path`);
      assert.ok(!domain.includes(" "), `${entry.id}: ${domain} contains a space`);
      assert.ok(domain.trim().length > 0, `${entry.id} has an empty domain`);
    }
  }
});

test("every standard-API entry carries a domain and the right dialect", () => {
  for (const entry of catalogue()) {
    if (entry.kind === "definition-required") continue;
    assert.ok(entry.domains.length > 0, `${entry.id} is ${entry.kind} but has no domain`);
    assert.equal(
      entry.protocol,
      entry.kind === "torznab" ? "torrent" : "usenet",
      `${entry.id} pairs ${entry.kind} with ${entry.protocol}`,
    );
  }
});

test("findEntry returns the entry for a known id and null for an unknown one", () => {
  assert.equal(findEntry("no-such-indexer"), null);
  assert.equal(findEntry(""), null);
  const entry = findEntry("nyaa");
  assert.ok(entry !== null, "nyaa should be catalogued");
  assert.equal(entry.name, "Nyaa");
  assert.equal(entry.protocol, "torrent");
});

test("presetFor marks definition-required and torznab entries differently", () => {
  const torznab = presetFor("animetosho");
  assert.ok(torznab !== null);
  assert.equal(torznab.kind, "torznab");
  assert.equal(torznab.requiresDefinition, false);
  assert.equal(torznab.requiresUrl, true);
  assert.deepEqual([...torznab.suggestedDomains], ["animetosho.org"]);

  const definition = presetFor("nyaa");
  assert.ok(definition !== null);
  assert.equal(definition.kind, "definition-required");
  assert.equal(definition.requiresDefinition, true);
  assert.equal(definition.requiresUrl, true);

  assert.equal(presetFor("no-such-indexer"), null);
});

test("searchCatalogue matches id, name and domain, case-insensitively", () => {
  const hits = searchCatalogue("nzb");
  assert.ok(hits.length >= 8, `expected many usenet hits, got ${hits.length}`);
  for (const hit of hits) {
    const haystack = `${hit.id} ${hit.name} ${hit.domains.join(" ")}`.toLowerCase();
    assert.ok(haystack.includes("nzb"), `${hit.id} does not match "nzb"`);
  }

  const byName = searchCatalogue("PIRATE");
  assert.ok(byName.some((entry) => entry.id === "thepiratebay"));

  const byDomain = searchCatalogue("nyaa.si");
  assert.equal(byDomain[0]?.id, "nyaa");

  assert.deepEqual(searchCatalogue("   "), []);
  assert.equal(searchCatalogue("nzb", { limit: 3 }).length, 3);
});

test("searchCatalogue ranks an exact id match first", () => {
  const exact = searchCatalogue("nzb-su");
  assert.equal(exact[0]?.id, "nzb-su");

  const geek = searchCatalogue("nzbgeek");
  assert.equal(geek[0]?.id, "nzbgeek");

  // Every "nzb" hit that matches on id outranks the ones that only match a name.
  const hits = searchCatalogue("nzb");
  const firstNameOnly = hits.findIndex((entry) => !entry.id.includes("nzb"));
  const lastIdMatch = hits.map((entry) => entry.id.includes("nzb")).lastIndexOf(true);
  assert.ok(firstNameOnly === -1 || firstNameOnly > lastIdMatch);
});

test("filterCatalogue narrows by protocol, privacy and media type", () => {
  const total = catalogue().length;

  const usenet = filterCatalogue({ protocol: "usenet" });
  assert.ok(usenet.length > 0);
  assert.ok(usenet.length < total);
  assert.ok(usenet.every((entry) => entry.protocol === "usenet"));

  const publicTorrents = filterCatalogue({ protocol: "torrent", privacy: "public" });
  assert.ok(publicTorrents.length > 0);
  assert.ok(
    publicTorrents.every(
      (entry) => entry.protocol === "torrent" && entry.privacy === "public",
    ),
  );

  const anime = filterCatalogue({ mediaType: "anime" });
  assert.ok(anime.length > 0);
  assert.ok(anime.every((entry) => entry.mediaTypes.includes("anime")));

  const standardApi = filterCatalogue({ kind: "torznab" });
  assert.ok(standardApi.length >= 1);
  assert.ok(standardApi.every((entry) => entry.kind === "torznab"));
  assert.ok(Object.isFrozen(standardApi));

  assert.equal(filterCatalogue({ mediaType: "not-a-media-type" }).length, 0);
});

test("validateCatalogue rejects a missing field, naming the entry", () => {
  const missingName = fixture();
  delete missingName["name"];
  rejects(missingName, "fixture", /name/);

  const missingDomains = fixture();
  delete missingDomains["domains"];
  rejects(missingDomains, "fixture", /domains/);
});

test("validateCatalogue rejects unknown vocabulary, naming the entry", () => {
  rejects(fixture({ kind: "ezra" }), "fixture", /kind/);
  rejects(fixture({ protocol: "gopher" }), "fixture", /protocol/);
  rejects(fixture({ privacy: "secret" }), "fixture", /privacy/);
  rejects(fixture({ mediaTypes: ["movie", "hologram"] }), "fixture", /mediaTypes/);
  rejects(fixture({ categories: ["movies", "podcasts"] }), "fixture", /categories/);
  rejects(fixture({ mediaTypes: [] }), "fixture", /mediaTypes/);
});

test("validateCatalogue rejects a duplicate or malformed id, naming the entry", () => {
  assert.throws(
    () => validateCatalogue([fixture(), fixture()]),
    (error: unknown) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /duplicate id/);
      assert.ok(error.message.includes("fixture"));
      return true;
    },
  );

  rejects(fixture({ id: "Not_Kebab" }), "Not_Kebab", /kebab-case/);
  rejects(fixture({ id: "-leading" }), "-leading", /kebab-case/);
});

test("validateCatalogue rejects a domain that is really a URL, naming the entry", () => {
  rejects(fixture({ domains: ["https://fixture.test"] }), "fixture", /scheme/);
  rejects(fixture({ domains: ["fixture.test/api"] }), "fixture", /path/);
  rejects(fixture({ domains: ["fixture test"] }), "fixture", /whitespace/);
});

test("validateCatalogue rejects a standard-API entry without a domain", () => {
  rejects(fixture({ domains: [] }), "fixture", /needs at least one domain/);
  rejects(fixture({ kind: "newznab", domains: [] }), "fixture", /needs at least one domain/);

  // The dialect and the protocol are two names for the same fact.
  rejects(fixture({ kind: "newznab", protocol: "torrent" }), "fixture", /usenet protocol/);
  rejects(fixture({ protocol: "usenet" }), "fixture", /torrent protocol/);

  // definition-required is exactly the case where an unknown domain is honest.
  const [definition] = validateCatalogue([fixture({ kind: "definition-required", domains: [] })]);
  assert.ok(definition !== undefined);
  assert.deepEqual([...definition.domains], []);
});

test("validateCatalogue rejects a non-array payload", () => {
  assert.throws(() => validateCatalogue({}), /array/);
  assert.throws(() => validateCatalogue("entries"), /array/);
});
