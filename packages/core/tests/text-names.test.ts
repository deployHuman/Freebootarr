/**
 * The shared name views: fold, displaySafe, foldKey and the path-segment check.
 *
 * The hostile inputs here are the shapes a decoder actually produces — an
 * unpaired surrogate, a decomposed accent, a lossily decoded invalid byte, a
 * control character — because the failure this module answers is one bad name
 * aborting a whole scan (`Lidarr/Lidarr#5411`) or splitting one artist into two
 * (`#6220`, `#6232`, `#5733`).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  displaySafe,
  fold,
  foldKey,
  isSafePathSegment,
  MAX_PATH_SEGMENT_BYTES,
  type PathSegmentRefused,
} from "../src/text/index.js";
import { release } from "../src/indexers/index.js";
import { fingerprintOf } from "../src/search/index.js";
import { normaliseArtistName } from "../src/wanted/sources/signals.js";

function releaseNamed(title: string) {
  return release({
    id: title,
    title,
    sizeBytes: 1_000,
    publishedAt: "2026-01-01T00:00:00.000Z",
    categories: [3000],
    indexerCategories: ["Audio/Lossless"],
    downloadUrl: `https://indexer.invalid/dl/${encodeURIComponent(title)}`,
    infoUrl: null,
    guid: title,
    protocol: "torrent",
    seeders: 1,
    peers: null,
    magnetUri: null,
    infoHash: null,
  });
}

function refusal(value: unknown): PathSegmentRefused {
  const check = isSafePathSegment(value);
  assert.equal(check.ok, false, `expected ${String(value).slice(0, 40)} to be refused`);
  if (check.ok) throw new Error("unreachable after the assertion above");
  return check;
}

test("fold folds diacritics, case, punctuation and spacing into one form", () => {
  assert.equal(fold("Beyoncé"), "beyonce");
  assert.equal(fold("  Sigur   Rós  "), "sigur ros");
  assert.equal(fold("MÖTLEY CRÜE!!!"), "motley crue");
  assert.equal(fold("AC/DC"), "ac dc");
  assert.equal(fold("The 1975"), "the 1975");
  assert.equal(fold("!!!"), "");
});

test("fold folds compatibility forms, and NFKC alone would not fold an accent", () => {
  assert.equal(fold("ＡＣ／ＤＣ"), "ac dc");
  assert.equal(fold("①"), "1");
  assert.equal(fold("ﬁ"), "fi");
  assert.equal(fold("Ⅻ"), "xii");
  assert.equal(fold("㍿"), "株式会社");
  // NFKC composes the accent, so the mark is only removable after NFD.
  assert.equal(fold("Beyonce\u0301"), "beyonce");
  assert.equal(fold("Beyoncé"), "beyonce");
});

test("an NFC name and its NFD spelling produce the same key", () => {
  const composed = "Beyoncé";
  const decomposed = composed.normalize("NFD");
  assert.notEqual(composed, decomposed);
  assert.equal(foldKey(decomposed), foldKey(composed));
  assert.equal(foldKey(decomposed), "beyonce");

  const hangul = "한";
  assert.notEqual(hangul, hangul.normalize("NFD"));
  assert.equal(foldKey(hangul.normalize("NFD")), foldKey(hangul));
  assert.equal(foldKey(hangul), "한", "a Hangul key stays composed, not Jamo");
});

test("the same artist written four ways is one key, and different artists do not collide", () => {
  const spellings = ["Beyoncé", "BEYONCE", "  Beyoncé  ", "Beyonce\u0301", "Beyoncé!"];
  const keys = new Set(spellings.map(foldKey));
  assert.equal(keys.size, 1);
  assert.deepEqual([...keys], ["beyonce"]);

  assert.notEqual(foldKey("Adele"), foldKey("Adelle"));
  assert.notEqual(foldKey("The 1975"), foldKey("The 1976"));
  assert.notEqual(foldKey("Dua Lipa"), foldKey("Dula Lipa"));
});

test("displaySafe normalises to NFC and keeps CJK and emoji", () => {
  assert.equal(displaySafe("Beyonce\u0301"), "Beyoncé");
  assert.equal(displaySafe("한"), "한");
  assert.equal(displaySafe("北京"), "北京");

  const family = "👨‍👩‍👧‍👦";
  assert.equal(displaySafe(family), family, "a zero-width-joiner emoji sequence survives intact");
  assert.equal(displaySafe("  a   b  "), "a b");
});

test("a lone surrogate becomes U+FFFD and a valid pair survives", () => {
  assert.equal(displaySafe("\uD800"), "\uFFFD");
  assert.equal(displaySafe("a\uDC00b"), "a\uFFFDb");
  assert.equal(displaySafe("a\uD800\uD800b"), "a\uFFFD\uFFFDb");

  const emoji = "😀";
  assert.equal(displaySafe(emoji), emoji);
});

test("control characters and line separators are replaced, never passed through", () => {
  assert.equal(displaySafe("a\u0000b"), "a\uFFFDb");
  assert.equal(displaySafe("\u0000"), "\uFFFD");
  assert.equal(displaySafe("a\u0000\u0001b"), "a\uFFFDb", "a run becomes one marker");
  assert.equal(displaySafe("a\tb"), "a\uFFFDb");
  assert.equal(displaySafe("a\u2028b"), "a\uFFFDb");
  assert.equal(displaySafe("\u001b[31mred"), "\uFFFD[31mred");
});

test("a lossily decoded buffer is usable and stable, never a throw", () => {
  const decoded = Buffer.from([
    0x42, 0x65, 0x79, 0x6f, 0x6e, 0x63, 0x65, 0xff, 0x20, 0x41,
  ]).toString("utf8");
  assert.equal(decoded, "Beyonce\uFFFD A");
  assert.equal(displaySafe(decoded), "Beyonce\uFFFD A");
  assert.equal(foldKey(decoded), "beyonce a");

  // CESU-8 bytes for a surrogate are not valid UTF-8; Node decodes them lossily.
  const cesu = Buffer.from([0xed, 0xa0, 0x80]).toString("utf8");
  assert.equal(displaySafe(cesu), "\uFFFD\uFFFD\uFFFD");
  assert.equal(foldKey(cesu), "");

  // A UTF-16 decode can hand back a genuinely unpaired surrogate.
  const utf16 = Buffer.from([0x41, 0x00, 0x00, 0xd8, 0x42, 0x00]).toString("utf16le");
  assert.equal(utf16, "A\uD800B");
  assert.equal(displaySafe(utf16), "A\uFFFDB");
  assert.equal(foldKey(utf16), "a b");
  assert.equal(foldKey(foldKey(utf16)), "a b");
});

test("hostile input never throws and never yields a non-string", () => {
  const hostile = [
    "",
    "\u0000",
    "\u0000\u0001\u001f\u007f\u0080\u009f",
    "\uD800",
    "\uDC00",
    "\uD800\uD800\uDC00",
    "\uFFFD",
    "Beyonce\u0301",
    "ＡＣ／ＤＣ",
    "👨‍👩‍👧‍👦",
    "\u202Eevil",
    "한".repeat(500),
    "a".repeat(4096),
    Buffer.from([0xff, 0xfe, 0xfd]).toString("utf8"),
  ];

  for (const value of hostile) {
    const display = displaySafe(value);
    const key = foldKey(value);
    const check = isSafePathSegment(value);
    assert.equal(typeof display, "string");
    assert.equal(typeof key, "string");
    assert.equal(typeof check.ok, "boolean");
    assert.equal(fold(display), key, "the key is the fold of the display form");
    assert.equal(foldKey(key), key, "the key is stable under its own fold");
  }
});

test("the wanted signals artist key is the shared key, not a second implementation", () => {
  const names = ["Beyoncé", "AC/DC", "한".normalize("NFD"), "①", "  Sigur   Rós "];
  for (const name of names) {
    assert.equal(normaliseArtistName(name), foldKey(name));
  }
  assert.equal(normaliseArtistName("한"), "한", "the documented Hangul improvement is pinned");
});

test("search identity compares a title through the shared fold, not a word split", () => {
  const accented = fingerprintOf(releaseNamed("Björk.S01E01.1080p.WEB-DL-GRP"));
  const plain = fingerprintOf(releaseNamed("Bjork.S01E01.1080p.WEB-DL-GRP"));
  assert.ok(accented !== null, "the accented title must still parse");
  assert.equal(accented, plain);
  assert.ok(accented.includes("|bjork|"), "the mark is removed, not turned into a break");
  assert.equal(accented.includes("bjo rk"), false);
});

test("isSafePathSegment accepts ordinary names, dots inside a name and CJK", () => {
  assert.deepEqual(isSafePathSegment("Beyoncé - Renaissance"), { ok: true });
  assert.deepEqual(isSafePathSegment("Show.S01E01.1080p.WEB-DL-GRP"), { ok: true });
  assert.deepEqual(isSafePathSegment("한"), { ok: true });
  assert.deepEqual(isSafePathSegment("👽 mix"), { ok: true });
  assert.deepEqual(isSafePathSegment("a..b"), { ok: true });
});

test("isSafePathSegment refuses each bad case with a distinct reason", () => {
  assert.equal(refusal("").reason, "empty");
  assert.equal(refusal("a/b").reason, "separator");
  assert.equal(refusal("a\\b").reason, "separator");
  assert.equal(refusal("CON").reason, "reserved");
  assert.equal(refusal("name.").reason, "trailing");
  assert.equal(refusal("x".repeat(300)).reason, "too-long");
  assert.equal(refusal(".").reason, "traversal");
  assert.equal(refusal("..").reason, "traversal");
  assert.equal(refusal("a\u0000b").reason, "control");
  assert.equal(refusal("a:b").reason, "forbidden");
  assert.equal(refusal(null).reason, "not-text");

  const reasons = new Set([
    refusal("").reason,
    refusal("a/b").reason,
    refusal("CON").reason,
    refusal("name.").reason,
    refusal("x".repeat(300)).reason,
    refusal(".").reason,
    refusal("a\u0000b").reason,
    refusal("a:b").reason,
    refusal(null).reason,
    refusal(undefined).reason,
    refusal(42).reason,
  ]);
  assert.equal(reasons.size, 9, "every refusal names a different defect");
});

test("every Windows device name is reserved, with or without an extension", () => {
  const reserved = [
    "CON",
    "con",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "com9",
    "LPT9",
    "CON.txt",
    "nul.tar.gz",
    "COM¹",
    "CONIN$",
    "CLOCK$",
  ];
  for (const name of reserved) {
    assert.equal(refusal(name).reason, "reserved", name);
  }
});

test("separators, trailing marks and control characters are each refused", () => {
  assert.equal(refusal("/").reason, "separator");
  assert.equal(refusal("\\").reason, "separator");
  assert.equal(refusal("name.").reason, "trailing");
  assert.equal(refusal("name ").reason, "trailing");
  assert.equal(refusal("name\u0007").reason, "control");
  assert.equal(refusal("a\tb").reason, "control");
});

test("the path-segment bound is 255 UTF-8 bytes, and 300 characters is refused", () => {
  assert.equal(MAX_PATH_SEGMENT_BYTES, 255);
  assert.deepEqual(isSafePathSegment("a".repeat(MAX_PATH_SEGMENT_BYTES)), { ok: true });
  assert.equal(refusal("a".repeat(MAX_PATH_SEGMENT_BYTES + 1)).reason, "too-long");

  // 85 Hangul syllables are 255 bytes; 86 are 258, so the bound is measured in
  // bytes and a wide script is refused sooner, exactly as a filesystem does.
  assert.deepEqual(isSafePathSegment("한".repeat(85)), { ok: true });
  assert.equal(refusal("한".repeat(86)).reason, "too-long");

  const check = refusal("a".repeat(300));
  assert.equal(check.reason, "too-long");
  assert.match(check.detail, /255/);
  assert.match(check.detail, /300/);
});
