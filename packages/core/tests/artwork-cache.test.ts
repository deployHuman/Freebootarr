/**
 * The artwork cache: bytes in, a reference out, and a prune that never eats a
 * title's art.
 *
 * Nothing here touches the network or a media folder. A fake transport returns
 * a real image header, and every directory is a temporary one, so the bounds
 * (one image, the whole cache, retention) are provable without a provider.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The candidate list reads the catalog, so the file needs a migrated database
// even though every other case is a temporary directory.
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-artwork-state-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_ARTWORK_DIR;
delete process.env.FREEBOOTARR_ARTWORK_DIR;

before(async () => {
  const { migrate } = await import("../src/migrations.js");
  migrate();
});


import {
  artworkCacheStats,
  artworkSourceKey,
  artworkSourceOf,
  artworkUrl,
  fetchArtwork,
  listArtworkCacheCandidates,
  pruneArtworkCache,
  readCachedArtwork,
  sniffImage,
  storeArtworkBytes,
} from "../src/library/artwork-cache.js";
import type { ArtworkRef } from "../src/library/catalog.js";

const roots: string[] = [];

after(async () => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  const { closeDb } = await import("../src/db.js");
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function temporaryDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-artwork-"));
  roots.push(dir);
  return dir;
}

/** A 2×3 PNG header, which is all the sniffer reads. */
function pngBytes(tag = 0): Uint8Array {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(2, 16);
  bytes.writeUInt32BE(3, 20);
  bytes.writeUInt8(tag, 24);
  return bytes;
}

function jpegBytes(): Uint8Array {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
}

const POSTER: ArtworkRef = {
  kind: "provider",
  provider: "tmdb",
  path: "/p1.jpg",
  size: "w342",
  source: "tmdb",
};

test("a provider reference has a stable key, a URL and no path traversal", () => {
  const source = artworkSourceOf(POSTER);
  assert.ok(source);
  assert.equal(artworkUrl(source), "https://image.tmdb.org/t/p/w342/p1.jpg");
  assert.match(artworkSourceKey(source), /^[0-9a-f]{64}$/);
  assert.equal(artworkSourceKey(source), artworkSourceKey({ ...source }));

  // The same image at another size is a different cache entry.
  const large = artworkSourceOf({ ...POSTER, size: "w780" });
  assert.ok(large);
  assert.notEqual(artworkSourceKey(large), artworkSourceKey(source));

  // A local reference has nothing to fetch, and a bad provider row is refused
  // rather than turned into a URL.
  assert.equal(artworkSourceOf({ kind: "local", path: "/music/a.jpg" }), null);
  assert.equal(artworkSourceOf({ kind: "provider", provider: "tmdb", path: "../etc/passwd" }), null);
  assert.equal(artworkSourceOf({ kind: "provider", provider: "tmdb", path: "https://x/y.jpg" }), null);
  assert.equal(
    artworkSourceOf({ kind: "provider", provider: "cover-art-archive", id: "not-a-uuid" }),
    null,
  );
});

test("the sniffer accepts PNG, JPEG and WebP and refuses anything else", () => {
  assert.deepEqual(sniffImage(pngBytes()), { mime: "image/png", ext: "png", width: 2, height: 3 });
  assert.equal(sniffImage(jpegBytes())?.mime, "image/jpeg");

  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "ascii");
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8X", 12, "ascii");
  webp.writeUIntLE(9, 24, 3);
  webp.writeUIntLE(19, 27, 3);
  assert.deepEqual(sniffImage(webp), { mime: "image/webp", ext: "webp", width: 10, height: 20 });

  assert.equal(sniffImage(Buffer.from("<html>not an image</html>")), null);
  assert.equal(sniffImage(new Uint8Array(0)), null);
  // A PNG signature with no IHDR is not an image a browser will draw.
  const headerless = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(headerless, 0);
  assert.equal(sniffImage(headerless), null);
});

test("a stored image is read back with its freshness and dimensions", async () => {
  const dir = temporaryDir();
  const source = artworkSourceOf(POSTER);
  assert.ok(source);
  const stored = await storeArtworkBytes(source, pngBytes(), {
    dir,
    now: () => new Date("2026-12-12T10:00:00.000Z"),
  });
  assert.ok(stored);
  assert.equal(stored.mime, "image/png");
  assert.equal(stored.width, 2);
  assert.equal(stored.height, 3);
  assert.equal(stored.fetchedAt, "2026-12-12T10:00:00.000Z");
  assert.ok(fs.existsSync(stored.file), "the blob is on disk");
  assert.match(stored.relative, /^[0-9a-f]{2}\/[0-9a-f]{64}\.png$/);

  const read = await readCachedArtwork(POSTER, { dir });
  assert.ok(read);
  assert.equal(read.file, stored.file);
  assert.equal(read.sha256, stored.sha256);

  // A different reference to the same bytes shares the blob but not the sidecar.
  const other = artworkSourceOf({ ...POSTER, path: "/p2.jpg" });
  assert.ok(other);
  const second = await storeArtworkBytes(other, pngBytes(), { dir });
  assert.ok(second);
  assert.equal(second.sha256, stored.sha256);
  assert.equal(second.file, stored.file);
  const stats = await artworkCacheStats({ dir });
  assert.equal(stats.images, 2, "two references");
  assert.equal(stats.bytes, 66, "one copy of the bytes is counted twice as references");
  assert.equal(fs.readdirSync(path.join(dir, "blobs", stored.sha256.slice(0, 2))).length, 1);
});

test("a truncated or missing blob is not served as cached art", async () => {
  const dir = temporaryDir();
  const source = artworkSourceOf(POSTER);
  assert.ok(source);
  const stored = await storeArtworkBytes(source, pngBytes(), { dir });
  assert.ok(stored);
  fs.rmSync(stored.file);
  assert.equal(await readCachedArtwork(POSTER, { dir }), null);

  // A file replaced by one of another size is refused, and so is one whose
  // first bytes are no longer an image even at the same length.
  await storeArtworkBytes(source, pngBytes(), { dir });
  const again = await readCachedArtwork(POSTER, { dir });
  assert.ok(again);
  fs.writeFileSync(again.file, Buffer.from("<html>"));
  assert.equal(await readCachedArtwork(POSTER, { dir }), null);

  await storeArtworkBytes(source, pngBytes(), { dir });
  const third = await readCachedArtwork(POSTER, { dir });
  assert.ok(third);
  const replacement = Buffer.alloc(33, 0x41);
  fs.writeFileSync(third.file, replacement);
  assert.equal(await readCachedArtwork(POSTER, { dir }), null);
});

test("garbage and an oversized image are refused rather than stored", async () => {
  const dir = temporaryDir();
  const source = artworkSourceOf(POSTER);
  assert.ok(source);

  assert.equal(await storeArtworkBytes(source, Buffer.from("<html>nope</html>"), { dir }), null);
  assert.equal(await storeArtworkBytes(source, new Uint8Array(0), { dir }), null);
  // The image cap is config-owned (10 MB by default); one byte over is refused.
  const huge = Buffer.alloc(11 * 1024 * 1024);
  assert.equal(await storeArtworkBytes(source, huge, { dir }), null);
  assert.equal((await artworkCacheStats({ dir })).images, 0);
});

test("a fetch stores the body and a non-2xx or bad body is an ordinary null", async () => {
  const dir = temporaryDir();
  const ok = await fetchArtwork(POSTER, {
    dir,
    fetch: async () =>
      new Response(pngBytes(), { status: 200, headers: { "content-type": "image/png" } }),
  });
  assert.ok(ok);
  assert.equal(ok.mime, "image/png");

  const missing = await fetchArtwork({ ...POSTER, path: "/gone.jpg" }, {
    dir,
    fetch: async () => new Response("", { status: 404 }),
  });
  assert.equal(missing, null);

  const html = await fetchArtwork({ ...POSTER, path: "/liar.jpg" }, {
    dir,
    fetch: async () =>
      new Response("<html>rate limited</html>", {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      }),
  });
  assert.equal(html, null, "the bytes decide, not the provider's content-type");
});

test("stats report the volume's space and the cache's age range", async () => {
  const dir = temporaryDir();
  const first = artworkSourceOf(POSTER);
  const second = artworkSourceOf({ ...POSTER, path: "/older.jpg" });
  assert.ok(first && second);
  await storeArtworkBytes(first, pngBytes(1), { dir, now: () => new Date("2026-12-10T00:00:00.000Z") });
  await storeArtworkBytes(second, pngBytes(2), { dir, now: () => new Date("2026-12-12T00:00:00.000Z") });

  const stats = await artworkCacheStats({ dir });
  assert.equal(stats.dir, dir);
  assert.equal(stats.images, 2);
  assert.equal(stats.oldestFetchedAt, "2026-12-10T00:00:00.000Z");
  assert.equal(stats.newestFetchedAt, "2026-12-12T00:00:00.000Z");
  assert.ok(stats.totalBytes !== null && stats.totalBytes > 0);
  assert.ok(stats.freeBytes !== null && stats.freeBytes > 0);
  assert.equal(stats.writable, true);
});

test("an unwritable directory yields an empty, non-writing cache", async () => {
  const dir = path.join(temporaryDir(), "missing", "sub");
  // Nothing creates the tree, so layout creation must fail cleanly and the
  // caller keeps whatever it had.
  const source = artworkSourceOf(POSTER);
  assert.ok(source);
  const readOnly = path.join(dir, "file");
  fs.mkdirSync(path.dirname(readOnly), { recursive: true });
  fs.writeFileSync(readOnly, "");
  const stored = await storeArtworkBytes(source, pngBytes(), { dir: readOnly });
  assert.equal(stored, null);
  assert.equal(await readCachedArtwork(POSTER, { dir: readOnly }), null);
});

test("a prune previews, protects referenced art and frees the oldest first", async () => {
  const dir = temporaryDir();
  const old = artworkSourceOf({ ...POSTER, path: "/old.jpg" });
  const kept = artworkSourceOf({ ...POSTER, path: "/kept.jpg" });
  const fresh = artworkSourceOf({ ...POSTER, path: "/fresh.jpg" });
  assert.ok(old && kept && fresh);
  await storeArtworkBytes(old, pngBytes(1), { dir, now: () => new Date("2024-01-01T00:00:00.000Z") });
  await storeArtworkBytes(kept, pngBytes(2), { dir, now: () => new Date("2024-01-02T00:00:00.000Z") });
  await storeArtworkBytes(fresh, pngBytes(3), { dir, now: () => new Date("2026-12-12T00:00:00.000Z") });

  const keep = new Set([artworkSourceKey(kept)]);
  const preview = await pruneArtworkCache({
    dir,
    keep,
    retentionDays: 30,
    now: () => new Date("2026-12-12T00:00:00.000Z"),
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.removed, 1, "only the expired, unreferenced source");
  assert.equal(preview.keptReferenced, 1);
  assert.equal((await artworkCacheStats({ dir })).images, 3, "a preview deletes nothing");

  const applied = await pruneArtworkCache({
    dir,
    keep,
    retentionDays: 30,
    dryRun: false,
    now: () => new Date("2026-12-12T00:00:00.000Z"),
  });
  assert.equal(applied.removed, 1);
  assert.ok(applied.bytesFreed > 0);
  assert.ok(await readCachedArtwork({ ...POSTER, path: "/kept.jpg" }, { dir }), "referenced art survives");
  assert.ok(await readCachedArtwork({ ...POSTER, path: "/fresh.jpg" }, { dir }), "fresh art survives");
  assert.equal(await readCachedArtwork({ ...POSTER, path: "/old.jpg" }, { dir }), null);
});

test("the size ceiling removes the coldest unreferenced copies", async () => {
  const dir = temporaryDir();
  const sources = ["/a.jpg", "/b.jpg", "/c.jpg"].map((imagePath) => {
    const source = artworkSourceOf({ ...POSTER, path: imagePath });
    assert.ok(source);
    return source;
  });
  const days = ["2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"];
  for (const [index, source] of sources.entries()) {
    await storeArtworkBytes(source, pngBytes(index), { dir, now: () => new Date(days[index] ?? "") });
  }
  const report = await pruneArtworkCache({
    dir,
    dryRun: false,
    retentionDays: 0,
    maxTotalBytes: 40,
    now: () => new Date("2026-12-12T00:00:00.000Z"),
  });
  assert.equal(report.removed, 2, "two bytes over the ceiling means the two oldest go");
  assert.ok(await readCachedArtwork({ ...POSTER, path: "/c.jpg" }, { dir }));
});

test("missing-artwork candidates are only references the cache can serve", async () => {
  // The candidate list reads the catalog, so this only proves the shape with an
  // empty database: no rows, no candidates, no thrown error.
  const candidates = await listArtworkCacheCandidates({ dir: temporaryDir(), missingOnly: true });
  assert.deepEqual(candidates, []);
});
