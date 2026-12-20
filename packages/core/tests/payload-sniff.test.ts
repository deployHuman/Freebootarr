/**
 * What a payload is, decided once.
 *
 * The two adapters that download a link used to disagree: one accepted any
 * window containing `<nzb`, the other required the XML declaration or the
 * `<nzb` opening tag first. One of them therefore called an HTML error page a
 * release. These cases pin the stricter rule, which is the one that refuses.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { looksLikeNzb, looksLikeTorrent } from "../src/indexers/payload.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("a torrent is recognised by its bencoded announce key", () => {
  assert.equal(looksLikeTorrent(bytes("d8:announce39:http://tracker.example/announcee")), true);
  assert.equal(looksLikeTorrent(bytes("<!doctype html><html>")), false);
  assert.equal(looksLikeTorrent(bytes("d")), false, "a prefix longer than the payload is not a match");
  assert.equal(looksLikeTorrent(new Uint8Array()), false);
});

test("an nzb needs a declaration or the root element, not a mention of nzb", () => {
  assert.equal(looksLikeNzb(bytes('<?xml version="1.0"?><nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">')), true);
  assert.equal(looksLikeNzb(bytes("<nzb>")), true);
  assert.equal(looksLikeNzb(bytes("\uFEFF  <nzb>")), true, "a byte-order mark and leading space are not content");
  assert.equal(
    looksLikeNzb(bytes("<html><body>No nzb here, honest</body></html>")),
    false,
    "the rule the two adapters disagreed about: a mention is not a document",
  );
});
