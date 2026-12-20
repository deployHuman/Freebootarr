/**
 * The three questions every payload reader asks, answered once.
 *
 * These were nine hand-written copies in three variants. The cases that matter
 * are the ones the copies disagreed about: blank-but-present, absent, and a base
 * URL with the spaces someone pasted around it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { optionalText, stripTrailingSlash, trimmedText } from "../src/text/values.js";

test("text is trimmed, and anything that is not text reads as empty", () => {
  assert.equal(trimmedText("  Album  "), "Album");
  assert.equal(trimmedText("   "), "");
  assert.equal(trimmedText(null), "");
  assert.equal(trimmedText(undefined), "");
  assert.equal(trimmedText(42), "", "a number is not text, and '42' would be a guess");
  assert.equal(trimmedText({}), "");
});

test("optional text separates absent from empty, which is what a decision needs", () => {
  assert.equal(optionalText(" value "), "value");
  assert.equal(optionalText(""), null);
  assert.equal(optionalText("   "), null, "blank is absent, not a value with spaces");
  assert.equal(optionalText(null), null);
});

test("a base URL has one spelling, whether or not it was pasted with spaces or slashes", () => {
  assert.equal(stripTrailingSlash("https://musicbrainz.org/"), "https://musicbrainz.org");
  assert.equal(stripTrailingSlash("https://musicbrainz.org///"), "https://musicbrainz.org");
  assert.equal(
    stripTrailingSlash("  https://musicbrainz.org/ws/2/  "),
    "https://musicbrainz.org/ws/2",
  );
  assert.equal(stripTrailingSlash("https://musicbrainz.org"), "https://musicbrainz.org");
  assert.equal(stripTrailingSlash("/"), "/", "the root stays a root, not an empty base");
  assert.equal(stripTrailingSlash("   "), "/");
});
