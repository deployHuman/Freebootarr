/**
 * One rule: is this path inside that one.
 *
 * The four copies this replaced disagreed about argument order and about a
 * trailing slash, so the point of these cases is the boundaries — the sibling
 * that shares a prefix, the root itself, and the spelling that differs only by
 * a slash.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { isUnder } from "../src/fs/containment.js";
import { isWithinRoot } from "../src/import/guard.js";

test("a root contains itself and everything below it, and nothing beside it", () => {
  assert.equal(isUnder("/music", "/music"), true);
  assert.equal(isUnder("/music", "/music/Artist/Album/01.flac"), true);
  assert.equal(isUnder("/music", "/musicbox/01.flac"), false, "a shared prefix is not containment");
  assert.equal(isUnder("/music", "/music/../etc/passwd"), false, "a parent escape is not below");
  assert.equal(isUnder("/music", "/"), false);
  assert.equal(isUnder("/", "/music"), true, "the filesystem root contains everything");
});

test("a trailing slash is not a difference", () => {
  assert.equal(isUnder("/music/", "/music/Artist"), true);
  assert.equal(isUnder("/music", "/music/"), true);
});

test("the two names for this rule cannot drift apart", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["/music", "/music/Artist"],
    ["/music", "/musicbox"],
    ["/music", "/music"],
    ["/", "/music"],
    ["/music", "/music/../etc"],
  ];
  for (const [root, candidate] of cases) {
    assert.equal(
      isWithinRoot(root, candidate),
      isUnder(root, candidate),
      `${root} vs ${candidate}`,
    );
  }
});
