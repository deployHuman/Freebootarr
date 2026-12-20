import { test } from "node:test";
import assert from "node:assert/strict";
import { asciiSlug, matchesTokens, normaliseSearch, plural, searchTokens } from "../lib/text";

test("plural picks the singular only for one", () => {
  assert.equal(plural(0, "item"), "0 items");
  assert.equal(plural(1, "item"), "1 item");
  assert.equal(plural(2, "item"), "2 items");
  assert.equal(plural(2, "entry", "entries"), "2 entries");
});

test("asciiSlug folds accents, dashes separators and trims dashes", () => {
  assert.equal(asciiSlug("Amélie"), "amelie");
  assert.equal(asciiSlug("AC/DC"), "ac-dc");
  assert.equal(asciiSlug("  Beyoncé  "), "beyonce");
  assert.equal(asciiSlug("--Already-slugged--"), "already-slugged");
  assert.equal(asciiSlug("!!!"), "");
  assert.equal(asciiSlug(""), "");
});

test("normaliseSearch lowercases and turns punctuation runs into one space", () => {
  assert.equal(normaliseSearch("  AC/DC  Live! "), "ac dc live");
  assert.equal(normaliseSearch("HELLO---World"), "hello world");
  assert.equal(normaliseSearch("  --- "), "");
});

test("searchTokens splits on spaces and drops empties", () => {
  assert.deepEqual(searchTokens("  AC/DC  Live! "), ["ac", "dc", "live"]);
  assert.deepEqual(searchTokens("   "), []);
});

test("matchesTokens requires every token and matches anything with none", () => {
  assert.equal(matchesTokens("AC/DC Live at Donington", ["ac", "live"]), true);
  assert.equal(matchesTokens("AC/DC Live at Donington", ["ac", "studio"]), false);
  assert.equal(matchesTokens("anything at all", []), true);
});
