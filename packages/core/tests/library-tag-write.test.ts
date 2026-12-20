/**
 * Tag repair: rewrite only what differs, never without a backup, never without
 * the switch.
 *
 * The writer's proofs are byte-level: a FLAC keeps its STREAMINFO, picture and
 * audio bytes and gains a comment block; an MP3 without a tag gains an ID3v2.3
 * tag; an unsupported container is refused. The service's proofs are policy:
 * a preview is read-only, the setting is off by default, an apply needs
 * `confirm`, the journal names a byte-identical backup, and a second preview
 * has nothing left to change.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, mp3, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-tag-write-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const MBID = "11111111-1111-1111-1111-111111111111";

function syncsafe(value: number): Buffer {
  return Buffer.from([
    (value >>> 21) & 0x7f,
    (value >>> 14) & 0x7f,
    (value >>> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function id3v23(frames: readonly { readonly id: string; readonly text: string }[]): Buffer {
  const body = Buffer.concat(
    frames.map((frame) => {
      const text = Buffer.concat([Buffer.from([1]), Buffer.from([0xff, 0xfe]), Buffer.from(frame.text, "utf16le")]);
      const header = Buffer.alloc(10);
      header.write(frame.id, 0, 4, "latin1");
      header.writeUInt32BE(text.length, 4);
      return Buffer.concat([header, text]);
    }),
  );
  const header = Buffer.alloc(10);
  header.write("ID3", 0, 3, "latin1");
  header[3] = 3;
  syncsafe(body.length).copy(header, 6);
  return Buffer.concat([header, body]);
}

function id3v24Unsync(titleBytes: Buffer): Buffer {
  const title = Buffer.concat([Buffer.from([0]), titleBytes]);
  const frame = Buffer.alloc(10);
  frame.write("TIT2", 0, 4, "latin1");
  syncsafe(title.length).copy(frame, 4);
  const body = Buffer.concat([frame, title]);
  const header = Buffer.alloc(10);
  header.write("ID3", 0, 3, "latin1");
  header[3] = 4;
  header[5] = 0x80;
  syncsafe(body.length).copy(header, 6);
  return Buffer.concat([header, body]);
}

function flacWithApplication(tags: Readonly<Record<string, string>>): Buffer {
  const base = flac(tags);
  const streamInfoEnd = 4 + 4 + 34;
  const application = Buffer.from([0x02, 0, 0, 4, ...Buffer.from("TEST", "latin1")]);
  return Buffer.concat([base.subarray(0, streamInfoEnd), application, base.subarray(streamInfoEnd)]);
}

test("a FLAC rewrite preserves audio, other blocks and untouched tags", async () => {
  const file = path.join(stateDir, "writer", "one.flac");
  const audio = Buffer.from("AUDIO-BYTES-AFTER-METADATA");
  write(file, Buffer.concat([
    flacWithApplication({ ALBUM: "Old album", TITLE: "Old title", COMMENT: "keep me" }),
    audio,
  ]));

  await core.writeTags(file, {
    TITLE: "New title",
    ALBUM: "New album",
    MUSICBRAINZ_ALBUMID: MBID,
  });

  const tags = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.ok(tags !== null);
  assert.equal(tags.fields.TITLE, "New title");
  assert.equal(tags.fields.ALBUM, "New album");
  assert.equal(tags.fields.COMMENT, "keep me");
  assert.equal(tags.fields.MUSICBRAINZ_ALBUMID, MBID);
  assert.equal(tags.audio?.lossless, true);
  assert.equal(tags.audio?.sampleRate, 44_100);
  assert.ok(fs.readFileSync(file).includes(Buffer.from("TEST", "latin1")));
  assert.ok(fs.readFileSync(file).subarray(-audio.length).equals(audio));
});

test("an MP3 without a tag gains one and keeps its audio", async () => {
  const file = path.join(stateDir, "writer", "untagged.mp3");
  const audio = mp3(5);
  write(file, audio);

  await core.writeTags(file, {
    TITLE: "One",
    ALBUM: "Album",
    ALBUMARTIST: "Artist",
    TRACKNUMBER: "1",
    MUSICBRAINZ_ALBUMID: MBID,
  });

  const tags = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.ok(tags !== null);
  assert.equal(tags.fields.TITLE, "One");
  assert.equal(tags.fields.ALBUM, "Album");
  assert.equal(tags.fields.ALBUMARTIST, "Artist");
  assert.equal(tags.fields.TRACKNUMBER, "1");
  assert.equal(tags.fields.MUSICBRAINZ_ALBUMID, MBID);
  assert.ok(fs.readFileSync(file).subarray(-audio.length).equals(audio));
});

test("an MP3 ID3v2.3 rewrite keeps unknown frames", async () => {
  const file = path.join(stateDir, "writer", "tagged.mp3");
  const audio = mp3(2);
  write(file, Buffer.concat([
    id3v23([
      { id: "TIT2", text: "Old title" },
      { id: "TPE1", text: "Keep artist" },
      { id: "COMM", text: "Keep comment" },
    ]),
    audio,
  ]));

  await core.writeTags(file, { TITLE: "New title" });

  const tags = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.ok(tags !== null);
  assert.equal(tags.fields.TITLE, "New title");
  assert.equal(tags.fields.ARTIST, "Keep artist");
  assert.ok(fs.readFileSync(file).subarray(-audio.length).equals(audio));
});

test("an ID3v2.4 unsynchronised tag is decoded and rewritten safely", async () => {
  const file = path.join(stateDir, "writer", "unsync.mp3");
  const audio = mp3(2);
  write(file, Buffer.concat([id3v24Unsync(Buffer.from([0x41, 0xff, 0x00])), audio]));
  const before = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.equal(before?.fields.TITLE, "Aÿ");

  await core.writeTags(file, { TITLE: "New title", DATE: "2001-05-15" });
  const after = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.equal(after?.fields.TITLE, "New title");
  assert.equal(after?.fields.DATE, "2001-05-15");
  assert.equal(fs.readFileSync(file)[5], 0, "the rewritten tag clears the unsynchronisation flag");
  assert.ok(fs.readFileSync(file).subarray(-audio.length).equals(audio));
});

test("a tag-writer refusal is classified as refused and leaves no backup", async () => {
  const file = path.join(stateDir, "writer", "v23-unsync.mp3");
  const audio = mp3(2);
  const tag = id3v23([{ id: "TIT2", text: "Old" }]);
  tag[5] = 0x80;
  write(file, Buffer.concat([tag, audio]));
  const before = fs.readFileSync(file);
  const result = await core.writeCanonicalMusicTags({
    runId: "writer-refusal",
    root: stateDir,
    path: file,
    catalogKey: "music:release:test",
    desired: { TITLE: "New title" },
    mode: "overwrite",
    dryRun: false,
    writeEnabled: true,
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.outcome, "refused");
  assert.equal(result.code, "unsupported-tag");
  assert.equal(result.backupPath, null);
  assert.ok(fs.readFileSync(file).equals(before));
  const rows = core.selectTagWritesForRun("writer-refusal");
  assert.equal(rows.at(-1)?.outcome, "refused");
});

test("an unsupported container is refused rather than guessed", async () => {
  const file = path.join(stateDir, "writer", "one.m4a");
  write(file, Buffer.from("not really an m4a"));
  await assert.rejects(
    () => core.writeTags(file, { TITLE: "One" }),
    (error: unknown) => error instanceof core.TagWriteError && error.code === "unsupported-format",
  );
});

interface ScanFixture {
  readonly root: string;
  readonly musicRoot: string;
  readonly file: string;
  readonly scanId: string;
  readonly itemId: number;
}

async function scanned(label: string): Promise<ScanFixture> {
  const root = path.join(stateDir, label);
  const musicRoot = path.join(root, "music");
  const file = path.join(musicRoot, "Artist", "Album", "01 - One.flac");
  write(file, Buffer.concat([
    flac({ MUSICBRAINZ_ALBUMID: MBID }),
    Buffer.from("AUDIO"),
  ]));
  const scan = await core.runLibraryScan({ roots: [{ path: musicRoot, mediaType: "music" }] });
  const page = core.getLibraryScanPage(scan.id, { limit: 10 });
  const item = page?.items[0];
  assert.ok(item !== undefined);
  assert.equal(item.confidence, "confirmed");
  return { root, musicRoot, file, scanId: scan.id, itemId: item.id };
}

test("preview is read-only, apply needs confirm and leaves a byte-identical backup", async () => {
  const fixture = await scanned("repair");
  const before = fs.readFileSync(fixture.file);
  core.writeSettings([{ key: "music.write_tags", value: false }], "test");

  const preview = await core.repairLibraryTags({
    scanId: fixture.scanId,
    items: [fixture.itemId],
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.writeTags, false);
  assert.equal(preview.items[0]?.action, "write");
  assert.deepEqual(
    preview.items[0]?.changes.map((change) => change.field),
    ["TITLE", "ALBUM", "ALBUMARTIST", "TRACKNUMBER"],
  );
  assert.ok(fs.readFileSync(fixture.file).equals(before));

  await assert.rejects(
    () => core.repairLibraryTags({ scanId: fixture.scanId, items: [fixture.itemId], dryRun: false, confirm: true }),
    (error: unknown) => error instanceof core.TagRepairError && error.code === "tags-disabled",
  );

  core.writeSettings([{ key: "music.write_tags", value: true }], "test");
  await assert.rejects(
    () => core.repairLibraryTags({ scanId: fixture.scanId, items: [fixture.itemId], dryRun: false }),
    (error: unknown) => error instanceof core.TagRepairError && error.code === "confirm-required",
  );

  const applied = await core.repairLibraryTags({
    scanId: fixture.scanId,
    items: [fixture.itemId],
    dryRun: false,
    confirm: true,
  });
  assert.equal(applied.writeTags, true);
  assert.equal(applied.counts.written, 1);
  const backup = applied.items[0]?.backupPath;
  assert.ok(backup !== null && backup !== undefined);
  assert.ok(fs.readFileSync(backup).equals(before));

  const tags = await core.readEmbeddedTags(fixture.file, fs.statSync(fixture.file).size);
  assert.ok(tags !== null);
  assert.equal(tags.fields.TITLE, "One");
  assert.equal(tags.fields.ALBUM, "Album");
  assert.equal(tags.fields.ALBUMARTIST, "Artist");
  assert.equal(tags.fields.TRACKNUMBER, "1");

  const rows = core.selectTagWritesForRun(applied.runId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.outcome, "written");
  assert.equal(rows[0]?.backup_path, backup);

  const stale = await core.repairLibraryTags({
    scanId: fixture.scanId,
    items: [fixture.itemId],
  });
  assert.equal(stale.items[0]?.outcome, "refused");
  assert.equal(stale.items[0]?.code, "changed-since-scan");

  const rescan = await core.runLibraryScan({
    roots: [{ path: fixture.musicRoot, mediaType: "music" }],
  });
  const page = core.getLibraryScanPage(rescan.id, { limit: 10 });
  const item = page?.items[0];
  assert.ok(item !== undefined);
  const again = await core.repairLibraryTags({ scanId: rescan.id, items: [item.id] });
  assert.equal(again.items[0]?.action, "skip");
  assert.equal(again.counts.skipped, 1);

  core.writeSettings([{ key: "music.write_tags", value: false }], "test");
});

test("extended MP3 tags keep the track total, numbered pair and TXXX fields", async () => {
  const file = path.join(stateDir, "writer", "extended.mp3");
  const audio = mp3(3);
  write(file, Buffer.concat([id3v23([{ id: "TCMP", text: "1" }]), audio]));
  await core.writeTags(file, {
    TITLE: "First Song",
    ARTIST: "The Band",
    ALBUMARTIST: "The Band",
    ALBUM: "Blue Album",
    TRACKNUMBER: "1",
    TRACKTOTAL: "2",
    DISCNUMBER: "1",
    DISCTOTAL: "2",
    DATE: "2001-05-15",
    GENRE: "Rock",
    COMPOSER: "Composer Person",
    LABEL: "Blue Label",
    ISRC: "GBAAA0100001",
    MEDIA: "CD",
    MUSICBRAINZ_ALBUMID: MBID,
    MUSICBRAINZ_RELEASEGROUPID: "22222222-2222-2222-2222-222222222222",
    MUSICBRAINZ_TRACKID: "track-id",
    MUSICBRAINZ_RECORDINGID: "recording-id",
    CATALOGNUMBER: "BLUE-001",
    BARCODE: "1234567890123",
    RELEASECOUNTRY: "GB",
    ORIGINALDATE: "2001-05-15",
    MUSICBRAINZ_ALBUMSTATUS: "Official",
    MUSICBRAINZ_ALBUMTYPE: "Album",
    RELEASETYPE: "Album",
  });
  const tags = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.ok(tags !== null);
  assert.equal(tags.fields.TITLE, "First Song");
  assert.equal(tags.fields.ARTIST, "The Band");
  assert.equal(tags.fields.ALBUMARTIST, "The Band");
  assert.equal(tags.fields.TRACKNUMBER, "1");
  assert.equal(tags.fields.TRACKTOTAL, "2");
  assert.equal(tags.fields.DISCNUMBER, "1");
  assert.equal(tags.fields.DISCTOTAL, "2");
  assert.equal(tags.fields.DATE, "2001-05-15");
  assert.equal(tags.fields.GENRE, "Rock");
  assert.equal(tags.fields.COMPOSER, "Composer Person");
  assert.equal(tags.fields.LABEL, "Blue Label");
  assert.equal(tags.fields.ISRC, "GBAAA0100001");
  assert.equal(tags.fields.MEDIA, "CD");
  assert.equal(tags.fields.MUSICBRAINZ_ALBUMID, MBID);
  assert.equal(tags.fields.MUSICBRAINZ_RELEASEGROUPID, "22222222-2222-2222-2222-222222222222");
  assert.equal(tags.fields.MUSICBRAINZ_TRACKID, "track-id");
  assert.equal(tags.fields.MUSICBRAINZ_RECORDINGID, "recording-id");
  assert.equal(tags.fields.CATALOGNUMBER, "BLUE-001");
  assert.equal(tags.fields.BARCODE, "1234567890123");
  assert.equal(tags.fields.RELEASECOUNTRY, "GB");
  assert.equal(tags.fields.ORIGINALDATE, "2001-05-15");
  assert.equal(tags.fields.MUSICBRAINZ_ALBUMSTATUS, "Official");
  assert.equal(tags.fields.MUSICBRAINZ_ALBUMTYPE, "Album");
  assert.equal(tags.fields.RELEASETYPE, "Album");
  assert.ok(fs.readFileSync(file).includes(Buffer.from("TCMP", "latin1")));
  assert.ok(fs.readFileSync(file).subarray(-audio.length).equals(audio));

  await core.writeTags(file, { TRACKTOTAL: "3" });
  const updated = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.equal(updated?.fields.TRACKNUMBER, "1");
  assert.equal(updated?.fields.TRACKTOTAL, "3");
  assert.equal(updated?.fields.DATE, "2001-05-15");
  assert.equal(updated?.fields.ARTIST, "The Band", "unchanged frames survive a partial rewrite");
});

test("an ID3v2.3 date rewrite replaces a stale TYER/TDAT and is idempotent", async () => {
  const file = path.join(stateDir, "writer", "dates.mp3");
  const audio = mp3(2);
  write(file, Buffer.concat([
    id3v23([
      { id: "TIT2", text: "Old title" },
      { id: "TYER", text: "1999" },
      { id: "TDAT", text: "3112" },
    ]),
    audio,
  ]));

  await core.writeTags(file, { DATE: "2001-05-15" });
  const first = await core.readEmbeddedTags(file, fs.statSync(file).size);
  assert.equal(first?.fields.DATE, "2001-05-15");
  const raw = fs.readFileSync(file);
  assert.equal(raw.toString("latin1").split("TYER").length - 1, 1, "the stale TYER frame is replaced");
  assert.equal(raw.toString("latin1").split("TDAT").length - 1, 1, "the stale TDAT frame is replaced");
  assert.ok(raw.subarray(-audio.length).equals(audio));

  const preview = await core.writeCanonicalMusicTags({
    runId: "date-idempotent",
    root: stateDir,
    path: file,
    catalogKey: "music:release:test",
    desired: { DATE: "2001-05-15" },
    mode: "overwrite",
    dryRun: true,
    writeEnabled: true,
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(preview.outcome, "skipped");
});
