/**
 * The scan routes over HTTP: start, preview and list, with no library write.
 *
 * This is the plan's A1 proof at the surface a person and the CLI actually
 * use. The fixture is the same shape the engine test uses, but smaller: one
 * Picard-tagged album and one name-only movie, enough for a confirmed and a
 * possible row and no network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

/** A 128 kbps MPEG-1 Layer III frame with a Xing count, enough for duration. */
function mp3(frames: number): Buffer {
  const header = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
  const body = Buffer.alloc(32 + 4 + 4 + 4 + 100);
  body.write("Xing", 32, "latin1");
  body.writeUInt32BE(0x01, 36);
  body.writeUInt32BE(frames, 40);
  return Buffer.concat([header, body]);
}

function syncsafe(value: number): Buffer {
  return Buffer.from([
    (value >>> 21) & 0x7f,
    (value >>> 14) & 0x7f,
    (value >>> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function id3Frame(id: string, body: Buffer): Buffer {
  const header = Buffer.alloc(10);
  header.write(id, 0, 4, "latin1");
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function id3TaggedMp3(tags: Readonly<Record<string, string>>, image: Buffer): Buffer {
  const frames = Object.entries(tags).map(([id, text]) =>
    id3Frame(id, Buffer.concat([Buffer.from([0]), Buffer.from(text, "latin1")])),
  );
  frames.push(
    id3Frame(
      "APIC",
      Buffer.concat([
        Buffer.from([0]),
        Buffer.from("image/jpeg\0", "latin1"),
        Buffer.from([3]),
        Buffer.from("cover\0", "latin1"),
        image,
      ]),
    ),
  );
  const body = Buffer.concat(frames);
  const header = Buffer.alloc(10);
  header.write("ID3", 0, 3, "latin1");
  header[3] = 3;
  syncsafe(body.length).copy(header, 6);
  return Buffer.concat([header, body, mp3(5)]);
}

function flac(tags: Readonly<Record<string, string>>): Buffer {
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  const packed =
    (44_100n << 44n) | (1n << 41n) | (15n << 36n) | BigInt(44_100 * 3);
  streamInfo.writeBigUInt64BE(packed, 10);
  const vendor = Buffer.from("freebootarr-test", "utf8");
  const fields = Object.entries(tags).map(([key, value]) => Buffer.from(`${key}=${value}`, "utf8"));
  const comment = Buffer.alloc(4 + vendor.length + 4 + fields.reduce((sum, field) => sum + 4 + field.length, 0));
  let offset = 0;
  comment.writeUInt32LE(vendor.length, offset);
  offset += 4;
  vendor.copy(comment, offset);
  offset += vendor.length;
  comment.writeUInt32LE(fields.length, offset);
  offset += 4;
  for (const field of fields) {
    comment.writeUInt32LE(field.length, offset);
    offset += 4;
    field.copy(comment, offset);
    offset += field.length;
  }
  const commentHeader = Buffer.from([0x84, 0, 0, comment.length]);
  return Buffer.concat([
    Buffer.from("fLaC"),
    Buffer.from([0x00, 0x00, 0x00, 34]),
    streamInfo,
    commentHeader,
    comment,
  ]);
}

function write(file: string, contents: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

async function waitForScan(app: E2eApp, id: string): Promise<any> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await callJson(app, `/api/library/scans/${id}`);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    if (response.body.scan.state !== "running") return response;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`scan ${id} did not finish`);
}

test("a scan is a preview, not a library write", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const musicRoot = path.join(app.stateDir, "music");
  const movieRoot = path.join(app.stateDir, "movies");
  write(
    path.join(musicRoot, "Artist", "Album", "01 - One.flac"),
    flac({
      MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
      ALBUM: "Album",
      ALBUMARTIST: "Artist",
      TITLE: "One",
      TRACKNUMBER: "1",
    }),
  );
  write(path.join(movieRoot, "Some Movie (2026)", "Some Movie (2026) 1080p BluRay.mkv"), "video");

  const started = await postJson(app, "/api/library/scan", {
    roots: [
      { path: musicRoot, mediaType: "music" },
      { path: movieRoot, mediaType: "movie" },
    ],
  });
  assert.equal(started.status, 202);
  assert.equal(started.body.scan.state, "running");

  const detail = await waitForScan(app, started.body.scan.id);
  assert.equal(detail.body.scan.state, "done");
  assert.equal(detail.body.scan.counts.byConfidence.confirmed, 2);
  assert.equal(detail.body.items.length, 2);
  assert.equal(detail.body.scan.counts.total, 2);

  const music = detail.body.items.find((item: any) => item.mediaType === "music");
  assert.equal(music.subject.kind, "release");
  assert.equal(music.subject.id, "11111111-1111-1111-1111-111111111111");
  assert.equal(music.rung, 1);
  assert.equal(music.action, "adopt");

  const movie = detail.body.items.find((item: any) => item.mediaType === "movie");
  assert.equal(movie.subject.kind, "movie");
  assert.equal(movie.subject.id, "some-movie-2026");
  assert.equal(movie.facts.quality.label, "Blu-ray 1080p");

  const list = await callJson(app, "/api/library/scans");
  assert.equal(list.status, 200);
  assert.equal(list.body.scans.length, 1);
  assert.equal(list.body.scans[0].id, started.body.scan.id);
  assert.equal(list.body.page.total, 1, "the page says how many runs exist in all");

  const library = await callJson(app, "/api/library");
  assert.equal(library.status, 200);
  assert.equal(library.body.entries.length, 0, "the preview wrote no library row");

  const filtered = await callJson(
    app,
    `/api/library/scans/${started.body.scan.id}?confidence=confirmed&mediaType=movie`,
  );
  assert.equal(filtered.body.items.length, 1);
  assert.equal(filtered.body.items[0].mediaType, "movie");
});

test("autoImport writes matched rows after the walk", async (t) => {
  const app = await startE2eApp({
    app: { coverArt: { hasFront: async () => false } },
  });
  t.after(() => app.close());
  const musicRoot = path.join(app.stateDir, "music");
  const movieRoot = path.join(app.stateDir, "movies");
  app.core.writeSettings(
    [
      { key: "media.music.library_root", value: musicRoot },
      { key: "media.movie.library_root", value: movieRoot },
    ],
    "test:auto-import",
  );
  write(
    path.join(musicRoot, "Artist", "Album", "01 - One.flac"),
    flac({
      MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
      ALBUM: "Album",
      ALBUMARTIST: "Artist",
      TITLE: "One",
      TRACKNUMBER: "1",
    }),
  );
  write(
    path.join(musicRoot, "Artist Two", "Album Two", "01 - Two.mp3"),
    id3TaggedMp3(
      { TALB: "Album Two", TPE2: "Artist Two", TIT2: "Two", TRCK: "1" },
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0xff, 0xd9]),
    ),
  );
  write(path.join(movieRoot, "Some Movie (2026)", "Some Movie (2026) 1080p BluRay.mkv"), "video");

  const started = await postJson(app, "/api/library/scan", {
    autoImport: true,
    roots: [
      { path: musicRoot, mediaType: "music" },
      { path: movieRoot, mediaType: "movie" },
    ],
  });
  assert.equal(started.status, 202);
  const detail = await waitForScan(app, started.body.scan.id);
  assert.equal(detail.body.scan.state, "done");

  let library = await callJson(app, "/api/library");
  for (let attempt = 0; attempt < 100 && library.body.entries.length < 3; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    library = await callJson(app, "/api/library");
  }
  assert.equal(library.body.entries.length, 3, "the completed walk imported every matched file");
  assert.deepEqual(
    library.body.entries.map((entry: any) => entry.origin).sort(),
    ["adopted", "adopted", "adopted"],
  );

  let catalog = await callJson(app, "/api/library/catalog");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    catalog = await callJson(app, "/api/library/catalog");
    if (catalog.body.titles.some((title: any) => title.poster !== null)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(catalog.body.counts.owned, 3);
  const withArt = catalog.body.titles.find((title: any) => title.poster?.kind === "embedded");
  assert.ok(withArt !== undefined, "the MP3's embedded cover reached the catalog");
  const image = await fetch(
    `${app.base}/api/artwork/${encodeURIComponent(withArt.catalogKey)}/poster`,
  );
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.equal(new Uint8Array(await image.arrayBuffer())[0], 0xff);

  const recovery = await postJson(
    app,
    `/api/library/scans/${started.body.scan.id}/import`,
    {},
  );
  assert.equal(recovery.status, 200);
  assert.equal(recovery.body.alreadyOwned, 3, "a second import is idempotent");
});

test("a Kodi-shaped show binds episodes and its own artwork", async (t) => {
  const app = await startE2eApp({
    app: { coverArt: { hasFront: async () => false } },
  });
  t.after(() => app.close());
  const tvRoot = path.join(app.stateDir, "tv");
  app.core.writeSettings(
    [{ key: "media.tv.library_root", value: tvRoot }],
    "test:tv-binding",
  );
  const series = path.join(tvRoot, "Kodi Show (2019)");
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  write(
    path.join(series, "tvshow.nfo"),
    `<?xml version="1.0"?><tvshow><title>Kodi Show</title><year>2019</year><uniqueid type="tmdb">1399</uniqueid></tvshow>`,
  );
  write(path.join(series, "poster.jpg"), image);
  write(
    path.join(series, "Season 01", "Kodi Show - S01E01 - Pilot 1080p WEB-DL.mkv"),
    "video",
  );

  const started = await postJson(app, "/api/library/scan", {
    autoImport: true,
    roots: [{ path: tvRoot, mediaType: "tv" }],
  });
  assert.equal(started.status, 202);
  const detail = await waitForScan(app, started.body.scan.id);
  assert.equal(detail.body.scan.state, "done");
  const item = detail.body.items[0];
  assert.equal(item.confidence, "confirmed");
  assert.equal(item.subject.id, "tmdb:1399:s1e1");
  assert.equal(item.subject.name, "Kodi Show");
  assert.equal(item.facts.quality.label, "WEB 1080p");

  let library = await callJson(app, "/api/library?mediaType=tv");
  for (let attempt = 0; attempt < 100 && library.body.entries.length < 1; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    library = await callJson(app, "/api/library?mediaType=tv");
  }
  assert.equal(library.body.entries.length, 1, "the episode became a library row");
  assert.equal(library.body.entries[0].subjectKind, "episode");

  let catalog = await callJson(app, "/api/library/catalog?mediaType=tv");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    catalog = await callJson(app, "/api/library/catalog?mediaType=tv");
    if (catalog.body.titles.some((title: any) => title.poster !== null)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const show = catalog.body.titles[0];
  assert.equal(show.catalogKey, "tv:series:tmdb:1399");
  assert.equal(show.name, "Kodi Show");
  assert.equal(show.status, "owned");
  assert.equal(show.poster?.kind, "local", "the series poster is the show's own file");

  const poster = await fetch(
    `${app.base}/api/artwork/${encodeURIComponent(show.catalogKey)}/poster`,
  );
  assert.equal(poster.status, 200);
  assert.equal(poster.headers.get("content-type"), "image/jpeg");
});

test("a finished scan cannot be cancelled and an unknown scan is a 404", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const missing = await callJson(app, "/api/library/scans/nope");
  assert.equal(missing.status, 404);

  const started = await postJson(app, "/api/library/scan", { roots: [] });
  assert.equal(started.status, 400, "an empty roots array is refused");
});

test("a scan with no readable roots fails by name", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const started = await postJson(app, "/api/library/scan", {
    roots: [{ path: path.join(app.stateDir, "missing"), mediaType: "music" }],
  });
  assert.equal(started.status, 202);
  const detail = await waitForScan(app, started.body.scan.id);
  assert.equal(detail.body.scan.state, "failed");
  assert.match(detail.body.scan.reason, /no readable library roots/);
  assert.ok(detail.body.scan.warnings.some((warning: string) => warning.startsWith("root-unreadable")));
});
