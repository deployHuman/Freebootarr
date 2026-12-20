import { test } from "node:test";
import assert from "node:assert/strict";

import { matchesTokens, normaliseSearch, searchTokens } from "../src/text/index.js";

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
