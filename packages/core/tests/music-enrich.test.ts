import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, mp3, signature, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-music-enrich-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
type ProviderCandidate = import("../src/index.js").ProviderCandidate;
type MusicEnrichProvider = import("../src/index.js").MusicEnrichProvider;
type Settings = import("../src/index.js").Settings;
let core: Core;
const RELEASE_ID = "11111111-1111-1111-1111-111111111111";
const GROUP_ID = "22222222-2222-2222-2222-222222222222";

function rawRelease(): unknown {
  return {
    id: RELEASE_ID,
    title: "Blue Album",
    date: "2001-05-15",
    country: "GB",
    status: "Official",
    barcode: "1234567890123",
    "artist-credit": [{ name: "The Band", joinphrase: "", artist: { id: "artist-1", name: "The Band" } }],
    "release-group": {
      id: GROUP_ID,
      title: "Blue Album",
      "primary-type": "Album",
      "secondary-types": [],
      "first-release-date": "2001-05-15",
    },
    "label-info": [{ label: { name: "Blue Label" }, "catalog-number": "BLUE-001" }],
    genres: [{ name: "Rock" }],
    media: [
      {
        position: 1,
        format: "CD",
        tracks: [
          {
            id: "track-1",
            number: "1",
            title: "First Song",
            length: 180000,
            recording: { id: "rec-1", title: "First Song", length: 180000, isrcs: ["GBAAA0100001"] },
          },
          {
            id: "track-2",
            number: "2",
            title: "Second Song",
            length: 240000,
            recording: { id: "rec-2", title: "Second Song", length: 240000 },
          },
        ],
      },
    ],
  };
}

function candidate(providerId: string, title: string, score = 0.95): ProviderCandidate {
  return {
    provider: "musicbrainz",
    providerId,
    kind: "release",
    name: title,
    sortName: null,
    disambiguation: null,
    score: Math.round(score * 100),
    confidence: score,
    artist: "The Band",
    date: { value: "2001", precision: "year" },
    primaryType: "Album",
    secondaryTypes: [],
    matchedAlias: null,
    country: null,
    area: null,
    beginArea: null,
    lifeSpan: null,
    gender: null,
    tags: [],
  };
}

function fakeProvider(overrides: Partial<MusicEnrichProvider> = {}): MusicEnrichProvider {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  return {
    searchReleases: async () => [candidate(RELEASE_ID, "Blue Album")],
    lookupRelease: async (id) => (id === RELEASE_ID ? rawRelease() : null),
    fetchCover: async () => ({ bytes: jpeg, mime: "image/jpeg" }),
    ...overrides,
  };
}

function settingsWith(options: {
  writeTags?: boolean;
  writeMetadata?: boolean;
  mode?: "overwrite" | "fill-missing";
} = {}): Settings {
  const base = core.effectiveSettings();
  return {
    ...base,
    music: { ...base.music, write_tags: options.writeTags ?? true },
    library: { ...base.library, write_metadata: options.writeMetadata ?? true },
    media: {
      ...base.media,
      music: {
        ...base.media.music,
        metadata: {
          ...base.media.music.metadata,
          mode: options.mode ?? "overwrite",
          nfo: true,
          json: true,
        },
        artwork: { write: true, format: "jpeg", size: "1200", filename: "cover" },
      },
    },
  };
}

function albumFixture(name: string): { root: string; albumDir: string; files: string[] } {
  const root = path.join(stateDir, name);
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file1 = path.join(albumDir, "01 - First Song.flac");
  const file2 = path.join(albumDir, "02 - Second Song.flac");
  write(
    file1,
    Buffer.concat([
      flac({
        TITLE: "First Song",
        ALBUM: "Blue Album",
        ALBUMARTIST: "The Band",
        ARTIST: "The Band",
        TRACKNUMBER: "1",
        DATE: "2001",
      }),
      Buffer.from("AUDIO-ONE"),
    ]),
  );
  write(
    file2,
    Buffer.concat([
      flac({
        TITLE: "Second Song",
        ALBUM: "Blue Album",
        ALBUMARTIST: "The Band",
        ARTIST: "The Band",
        TRACKNUMBER: "2",
        DATE: "2001",
      }),
      Buffer.from("AUDIO-TWO"),
    ]),
  );
  return { root, albumDir, files: [file1, file2] };
}

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("dry-run plans canonical tags and sidecars without touching files", async () => {
  const fixture = albumFixture("dry");
  const before = signature(fixture.root);
  const result = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:123",
    root: fixture.root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files: fixture.files,
    dryRun: true,
    runId: "run-dry",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.status, "preview");
  assert.equal(result.releaseMbid, RELEASE_ID);
  assert.equal(result.counts.matched, 2);
  assert.equal(result.counts.tagsPlanned, 2);
  assert.equal(result.counts.artifactsPlanned, 3);
  assert.equal(result.counts.tagsWritten, 0);
  assert.equal(result.files[0]?.tag?.changes.some((change) => change.field === "MUSICBRAINZ_ALBUMID"), true);
  assert.equal(signature(fixture.root), before);
});

test("apply writes unified tags, album.nfo, album.json and cover.jpg with journaled backups", async () => {
  const fixture = albumFixture("apply");
  const staleNfo = "<album><title>Stale</title></album>\n";
  write(path.join(fixture.albumDir, "album.nfo"), staleNfo);
  const result = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:124",
    root: fixture.root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files: fixture.files,
    dryRun: false,
    runId: "run-apply",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.status, "done");
  assert.equal(result.counts.tagsWritten, 2);
  assert.equal(result.counts.artifactsWritten, 3);

  for (const [index, file] of fixture.files.entries()) {
    const tags = await core.readEmbeddedTags(file, fs.statSync(file).size);
    assert.equal(tags?.fields.TITLE, index === 0 ? "First Song" : "Second Song");
    assert.equal(tags?.fields.ALBUMARTIST, "The Band");
    assert.equal(tags?.fields.MUSICBRAINZ_ALBUMID, RELEASE_ID);
    assert.equal(tags?.fields.MUSICBRAINZ_RELEASEGROUPID, GROUP_ID);
    assert.equal(tags?.fields.TRACKTOTAL, "2");
    assert.equal(tags?.fields.DISCTOTAL, "1");
    assert.equal(tags?.fields.TRACKNUMBER, String(index + 1));
    assert.equal(tags?.fields.LABEL, "Blue Label");
    assert.equal(tags?.fields.CATALOGNUMBER, "BLUE-001");
    assert.equal(tags?.fields.DATE, "2001-05-15");
    assert.equal(fs.readFileSync(file).subarray(-9).toString(), index === 0 ? "AUDIO-ONE" : "AUDIO-TWO");
  }
  const nfo = fs.readFileSync(path.join(fixture.albumDir, "album.nfo"), "utf8");
  assert.match(nfo, /<musicbrainzalbumid>11111111-1111-1111-1111-111111111111<\/musicbrainzalbumid>/);
  const json = JSON.parse(fs.readFileSync(path.join(fixture.albumDir, "album.json"), "utf8")) as Record<string, unknown>;
  assert.equal(json.releaseId, RELEASE_ID);
  const cover = fs.readFileSync(path.join(fixture.albumDir, "cover.jpg"));
  assert.equal(cover[0], 0xff);
  assert.equal(cover[1], 0xd8);

  const tagWrites = core.selectTagWritesForRun("run-apply");
  assert.equal(tagWrites.length, 2);
  assert.equal(tagWrites.every((row) => row.catalog_key === "music:release:deezer:124" && row.outcome === "written"), true);
  for (const row of tagWrites) {
    assert.ok(row.backup_path !== null && fs.existsSync(row.backup_path));
  }
  const metadataWrites = core.selectMetadataWritesForRun("run-apply");
  assert.equal(metadataWrites.length, 3);
  const nfoRow = metadataWrites.find((row) => row.kind === "nfo");
  assert.ok(nfoRow?.backup_path != null);
  assert.equal(fs.readFileSync(nfoRow.backup_path, "utf8"), staleNfo);

  const undo = await core.undoLibraryMetadataWrite("run-apply", { dryRun: false, actor: "test" });
  assert.equal(undo.counts.undone, 3);
  assert.equal(fs.readFileSync(path.join(fixture.albumDir, "album.nfo"), "utf8"), staleNfo);
  assert.equal(fs.existsSync(path.join(fixture.albumDir, "album.json")), false);
  assert.equal(fs.existsSync(path.join(fixture.albumDir, "cover.jpg")), false);
});

test("a second apply is idempotent and fill-missing preserves existing values", async () => {
  const fixture = albumFixture("idempotent");
  const first = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:125",
    root: fixture.root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files: fixture.files,
    dryRun: false,
    runId: "run-idem-1",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(first.status, "done");
  const before = signature(fixture.root);
  const second = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:125",
    root: fixture.root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files: fixture.files,
    dryRun: false,
    runId: "run-idem-2",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(second.status, "done");
  assert.equal(second.counts.tagsWritten, 0);
  assert.equal(second.counts.tagsSkipped, 2);
  assert.equal(second.counts.artifactsWritten, 0);
  assert.equal(second.counts.artifactsSkipped, 3);
  assert.equal(signature(fixture.root), before);
  assert.equal(core.selectTagWritesForRun("run-idem-2").length, 0);
  assert.equal(core.selectMetadataWritesForRun("run-idem-2").length, 0);

  const custom = albumFixture("fill-missing");
  const firstFile = custom.files[0];
  assert.ok(firstFile !== undefined);
  write(
    firstFile,
    Buffer.concat([
      flac({
        TITLE: "My Personal Title",
        ALBUM: "Blue Album",
        ALBUMARTIST: "The Band",
        TRACKNUMBER: "1",
      }),
      Buffer.from("AUDIO-ONE"),
    ]),
  );
  const filled = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:126",
    root: custom.root,
    settings: settingsWith({ mode: "fill-missing" }),
    provider: fakeProvider(),
    files: custom.files,
    dryRun: false,
    runId: "run-fill",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(filled.counts.tagsWritten, 2);
  const tags = await core.readEmbeddedTags(firstFile, fs.statSync(firstFile).size);
  assert.equal(tags?.fields.TITLE, "My Personal Title");
  assert.equal(tags?.fields.MUSICBRAINZ_ALBUMID, RELEASE_ID);
});

test("ambiguous releases and unmatched files stop for review without writes", async () => {
  const fixture = albumFixture("review");
  const before = signature(fixture.root);
  const otherId = "99999999-9999-9999-9999-999999999999";
  const otherRelease = rawRelease() as Record<string, unknown>;
  otherRelease.id = otherId;
  otherRelease.media = [
    {
      position: 1,
      format: "CD",
      tracks: [
        { id: "x1", number: "1", title: "Different One", length: 100000, recording: { id: "r1", title: "Different One" } },
        { id: "x2", number: "2", title: "Different Two", length: 100000, recording: { id: "r2", title: "Different Two" } },
      ],
    },
  ];
  const ambiguous = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:127",
    root: fixture.root,
    settings: settingsWith(),
    provider: fakeProvider({
      searchReleases: async () => [candidate(RELEASE_ID, "Blue Album"), candidate(otherId, "Blue Album")],
      lookupRelease: async (id) => (id === RELEASE_ID ? rawRelease() : id === otherId ? otherRelease : null),
    }),
    files: fixture.files,
    dryRun: false,
    runId: "run-review-1",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(ambiguous.status, "review");
  assert.match(ambiguous.reason ?? "", /different track lists/);
  assert.equal(signature(fixture.root), before);

  const third = path.join(fixture.albumDir, "03 - Extra.flac");
  write(third, Buffer.concat([flac({ TITLE: "Extra", TRACKNUMBER: "3" }), Buffer.from("AUDIO")]));
  const unmatched = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:128",
    root: fixture.root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files: [...fixture.files, third],
    dryRun: false,
    runId: "run-review-2",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(unmatched.status, "review");
  assert.match(unmatched.reason ?? "", /matched unambiguously/);
});

test("near-tied MusicBrainz editions with equivalent track lists resolve to the higher score", async () => {
  const otherId = "88888888-8888-8888-8888-888888888888";
  const otherRelease = (length1: number, length2: number): Record<string, unknown> => {
    const release = rawRelease() as Record<string, unknown>;
    release.id = otherId;
    delete release.status;
    release.media = [
      {
        position: 1,
        format: "CD",
        tracks: [
          {
            id: "o1",
            number: "1",
            title: "First Song",
            length: length1,
            recording: { id: "ro1", title: "First Song" },
          },
          {
            id: "o2",
            number: "2",
            title: "Second Song",
            length: length2,
            recording: { id: "ro2", title: "Second Song" },
          },
        ],
      },
    ];
    return release;
  };
  const provider = (length1: number, length2: number) =>
    fakeProvider({
      searchReleases: async () => [candidate(RELEASE_ID, "Blue Album"), candidate(otherId, "Blue Album")],
      lookupRelease: async (id) =>
        id === RELEASE_ID ? rawRelease() : id === otherId ? otherRelease(length1, length2) : null,
    });

  const fixture = albumFixture("near-tie");
  const resolved = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:130",
    root: fixture.root,
    settings: settingsWith(),
    provider: provider(182_500, 242_500),
    files: fixture.files,
    dryRun: false,
    runId: "run-near-tie",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(resolved.status, "done");
  assert.equal(resolved.releaseMbid, RELEASE_ID);
  assert.match(resolved.note ?? "", /equivalent editions/);

  const reviewFixture = albumFixture("near-tie-review");
  const review = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:131",
    root: reviewFixture.root,
    settings: settingsWith(),
    provider: provider(183_500, 243_500),
    files: reviewFixture.files,
    dryRun: false,
    runId: "run-near-tie-review",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(review.status, "review");
  assert.match(review.reason ?? "", /not decisive/);
});

test("an MP3 album writes a full ID3v2.3 date and is idempotent on the second pass", async () => {
  const root = path.join(stateDir, "mp3");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const files = [
    path.join(albumDir, "01 - First Song.mp3"),
    path.join(albumDir, "02 - Second Song.mp3"),
  ];
  write(files[0] as string, mp3(2));
  write(files[1] as string, mp3(2));
  const first = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:132",
    root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files,
    dryRun: false,
    runId: "run-mp3-idem-1",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(first.status, "done");
  assert.equal(first.counts.tagsWritten, 2);
  const tags = await core.readEmbeddedTags(files[0] as string, fs.statSync(files[0] as string).size);
  assert.equal(tags?.fields.DATE, "2001-05-15");
  const afterFirst = signature(root);

  const second = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:132",
    root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files,
    dryRun: false,
    runId: "run-mp3-idem-2",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(second.status, "done");
  assert.equal(second.counts.tagsWritten, 0);
  assert.equal(second.counts.tagsSkipped, 2);
  assert.equal(signature(root), afterFirst);
});

test("files spanning multiple album folders stop for review without writing sidecars", async () => {
  const root = path.join(stateDir, "spread");
  const firstDir = path.join(root, "The Band", "Blue Album (2001)");
  const secondDir = path.join(root, "The Band", "Blue Album (Deluxe) (2001)");
  const files = [
    path.join(firstDir, "01 - First Song.flac"),
    path.join(secondDir, "02 - Second Song.flac"),
  ];
  write(files[0] as string, Buffer.concat([flac({ TITLE: "First Song", TRACKNUMBER: "1" }), Buffer.from("AUDIO-ONE")]));
  write(files[1] as string, Buffer.concat([flac({ TITLE: "Second Song", TRACKNUMBER: "2" }), Buffer.from("AUDIO-TWO")]));
  const before = signature(root);
  const result = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:133",
    root,
    settings: settingsWith(),
    provider: fakeProvider({
      searchReleases: async () => {
        throw new Error("the provider must not be called for a spread album");
      },
      lookupRelease: async () => {
        throw new Error("the provider must not be called for a spread album");
      },
    }),
    files,
    dryRun: false,
    runId: "run-spread",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.status, "review");
  assert.match(result.reason ?? "", /span more than one folder/);
  assert.equal(signature(root), before);
  assert.equal(fs.existsSync(path.join(root, "The Band", "album.nfo")), false);
  assert.equal(fs.existsSync(path.join(firstDir, "album.nfo")), false);
});

test("conflicting embedded MusicBrainz release ids stop for review", async () => {
  const root = path.join(stateDir, "conflicting-ids");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const files = [
    path.join(albumDir, "01 - First Song.flac"),
    path.join(albumDir, "02 - Second Song.flac"),
  ];
  write(files[0] as string, Buffer.concat([
    flac({ TITLE: "First Song", TRACKNUMBER: "1", MUSICBRAINZ_ALBUMID: RELEASE_ID }),
    Buffer.from("AUDIO-ONE"),
  ]));
  write(files[1] as string, Buffer.concat([
    flac({
      TITLE: "Second Song",
      TRACKNUMBER: "2",
      MUSICBRAINZ_ALBUMID: "99999999-9999-9999-9999-999999999999",
    }),
    Buffer.from("AUDIO-TWO"),
  ]));
  const result = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:134",
    root,
    settings: settingsWith(),
    provider: fakeProvider({
      searchReleases: async () => {
        throw new Error("the provider must not be called with conflicting release ids");
      },
      lookupRelease: async () => {
        throw new Error("the provider must not be called with conflicting release ids");
      },
    }),
    files,
    dryRun: false,
    runId: "run-conflict",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.status, "review");
  assert.match(result.reason ?? "", /different MusicBrainz release ids/);
  assert.equal(result.counts.tagsWritten, 0);
});

test("an unsupported container is reported as needs-attention instead of done", async () => {
  const root = path.join(stateDir, "partial");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const flacFile = path.join(albumDir, "01 - First Song.flac");
  const m4aFile = path.join(albumDir, "02 - Second Song.m4a");
  write(
    flacFile,
    Buffer.concat([flac({ TITLE: "First Song", TRACKNUMBER: "1" }), Buffer.from("AUDIO-ONE")]),
  );
  write(m4aFile, Buffer.from("not really an m4a"));
  const result = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:135",
    root,
    settings: settingsWith(),
    provider: fakeProvider(),
    files: [flacFile, m4aFile],
    dryRun: false,
    runId: "run-partial",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.status, "review");
  assert.match(result.reason ?? "", /unsupported-format/);
  assert.equal(result.counts.tagsWritten, 1);
  assert.equal(result.counts.tagsRefused, 1);
  assert.equal(result.counts.artifactsWritten, 3);
});

test("switches off skip writes and leave the album untouched", async () => {
  const fixture = albumFixture("disabled");
  const before = signature(fixture.root);
  const result = await core.enrichMusicAlbum({
    catalogKey: "music:release:deezer:129",
    root: fixture.root,
    settings: settingsWith({ writeTags: false, writeMetadata: false }),
    provider: fakeProvider(),
    files: fixture.files,
    dryRun: false,
    runId: "run-disabled",
    actor: "test",
    at: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(result.status, "skipped");
  assert.equal(result.counts.tagsRefused, 2);
  assert.equal(result.counts.artifactsRefused, 3);
  assert.equal(signature(fixture.root), before);
  assert.equal(core.selectTagWritesForRun("run-disabled").length, 0);
  assert.equal(core.selectMetadataWritesForRun("run-disabled").length, 0);
});

test("an outage is classified by the provider's instruction, not by the status alone", () => {
  // A 503 with a Retry-After is the provider naming its wait: the queue defers
  // by it and a pass may ask about the next album.
  assert.equal(
    core.providerOutageOf(
      new core.ProviderError("unavailable", "busy", { status: 503, retryAfterMs: 1_000 }),
    ),
    "throttled",
  );
  // No header at all is an outage: our own multi-minute pause, so a pass stops.
  assert.equal(
    core.providerOutageOf(new core.ProviderError("unavailable", "unwell", { status: 503 })),
    "degraded",
  );
  // A refusal of the address is a block, left alone the longest.
  assert.equal(
    core.providerOutageOf(new core.ProviderError("unavailable", "refused", { status: 403 })),
    "blocked",
  );
  // A transport failure has no status, and is never an answer about the album.
  assert.equal(
    core.providerOutageOf(new core.ProviderError("unavailable", "could not be reached")),
    "degraded",
  );
  // The provider's own classification wins when it carried one.
  assert.equal(
    core.providerOutageOf(
      new core.ProviderError("rate-limited", "busy", { status: 503, fault: "throttled" }),
    ),
    "throttled",
  );
  // An answer, however unwelcome, is not an outage.
  assert.equal(
    core.providerOutageOf(new core.ProviderError("invalid-response", "not json", { status: 200 })),
    null,
  );
  assert.equal(
    core.providerOutageOf(new core.ProviderError("missing", "not found", { status: 404 })),
    null,
  );
  assert.equal(core.providerOutageOf(new Error("plain")), null);
});
