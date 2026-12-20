import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INFO_HASH_LENGTHS,
  V1_INFO_HASH_LENGTHS,
  infoHashFromMagnet,
  normaliseTorrentHash,
} from "../src/torrent/hash.js";

const V1 = "0123456789abcdef0123456789abcdef01234567";
/** The same 20 bytes as `V1`, written in base32. */
const V1_BASE32 = "aerukz4jvpg66ajdivtytk6n54asgrlh";
const V2 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("a v1 or v2 hash is lower-cased and trimmed", () => {
  assert.equal(normaliseTorrentHash(V1), V1);
  assert.equal(normaliseTorrentHash(V2), V2);
  assert.equal(normaliseTorrentHash(`  ${V1.toUpperCase()}  `), V1);
  assert.equal(normaliseTorrentHash(V1, V1_INFO_HASH_LENGTHS), V1);
  assert.deepEqual([...INFO_HASH_LENGTHS], [40, 64]);
});

test("a client that speaks v1 refuses a v2 id", () => {
  assert.equal(normaliseTorrentHash(V2, V1_INFO_HASH_LENGTHS), null);
  assert.equal(normaliseTorrentHash(V1, V1_INFO_HASH_LENGTHS), V1);
});

test("a base32 btih folds to the hex its adapter accepts", () => {
  assert.equal(normaliseTorrentHash(V1_BASE32), V1);
  assert.equal(normaliseTorrentHash(V1_BASE32.toUpperCase()), V1);
  assert.equal(normaliseTorrentHash(V1_BASE32, V1_INFO_HASH_LENGTHS), V1);
});

test("anything that is not a hash is refused", () => {
  assert.equal(normaliseTorrentHash(null), null);
  assert.equal(normaliseTorrentHash(undefined), null);
  assert.equal(normaliseTorrentHash(40), null);
  assert.equal(normaliseTorrentHash(""), null);
  assert.equal(normaliseTorrentHash(V1.slice(1)), null);
  assert.equal(normaliseTorrentHash(`${V1}0`), null);
  assert.equal(normaliseTorrentHash(V2.slice(1)), null);
  assert.equal(normaliseTorrentHash(`${V2}0`), null);
  // `g` is outside hex even though it is inside base32.
  assert.equal(normaliseTorrentHash("g".repeat(40)), null);
  // `1` and `8` are outside the base32 alphabet.
  assert.equal(normaliseTorrentHash(`1${V1_BASE32.slice(1)}`), null);
  assert.equal(normaliseTorrentHash(`8${V1_BASE32.slice(1)}`), null);
});

test("a magnet names a v1 hash in hex or base32", () => {
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btih:${V1}`), V1);
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btih:${V1.toUpperCase()}`), V1);
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btih:${V1_BASE32}`), V1);
  assert.equal(
    infoHashFromMagnet(`magnet:?xt=urn:btih:${V1_BASE32}`, V1_INFO_HASH_LENGTHS),
    V1,
  );
});

test("a btmh multihash is a v2 hash, with or without its 0x1220 prefix", () => {
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btmh:1220${V2}`), V2);
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btmh:${V2}`), V2);
});

test("a v1-only client gets nothing from a v2-only magnet", () => {
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btmh:1220${V2}`, V1_INFO_HASH_LENGTHS), null);
});

test("the first xt that names a hash wins; a URL has none", () => {
  assert.equal(infoHashFromMagnet(`magnet:?xt=urn:btmh:1220${V2}&xt=urn:btih:${V1}`), V2);
  assert.equal(infoHashFromMagnet(`magnet:?dn=no-hash-here`), null);
  assert.equal(infoHashFromMagnet("https://example.test/release.torrent"), null);
  assert.equal(infoHashFromMagnet("not a url"), null);
});
