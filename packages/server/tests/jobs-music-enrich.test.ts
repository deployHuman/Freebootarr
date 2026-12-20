import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { flac, mp3, write } from "../../core/tests/support-media.js";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-jobs-music-enrich-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type Jobs = typeof import("../src/jobs.js");
let core: Core;
let jobs: Jobs;

const NOW = "2026-12-16T12:00:00.000Z";
const RELEASE_ID = "11111111-1111-1111-1111-111111111111";
const CATALOG_KEY = "music:release:deezer:700";

function rawRelease(): unknown {
  return {
    id: RELEASE_ID,
    title: "Blue Album",
    date: "2001-05-15",
    "artist-credit": [{ name: "The Band", joinphrase: "", artist: { id: "artist-1", name: "The Band" } }],
    "release-group": {
      id: "22222222-2222-2222-2222-222222222222",
      title: "Blue Album",
      "primary-type": "Album",
      "secondary-types": [],
      "first-release-date": "2001-05-15",
    },
    media: [
      {
        position: 1,
        format: "CD",
        tracks: [
          { id: "t1", number: "1", title: "First Song", length: 180000, recording: { id: "r1", title: "First Song" } },
          { id: "t2", number: "2", title: "Second Song", length: 240000, recording: { id: "r2", title: "Second Song" } },
        ],
      },
    ],
  };
}

function fakeProvider(): import("@freebootarr/core").MusicEnrichProvider {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  return {
    searchReleases: async () => [
      {
        provider: "musicbrainz",
        providerId: RELEASE_ID,
        kind: "release",
        name: "Blue Album",
        sortName: null,
        disambiguation: null,
        score: 100,
        confidence: 1,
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
      },
    ],
    lookupRelease: async (id) => (id === RELEASE_ID ? rawRelease() : null),
    fetchCover: async () => ({ bytes: jpeg, mime: "image/jpeg" }),
  };
}

function settings(): import("@freebootarr/core").Settings {
  const base = core.effectiveSettings();
  return {
    ...base,
    music: { ...base.music, write_tags: true },
    library: { ...base.library, write_metadata: true },
    media: {
      ...base.media,
      music: {
        ...base.media.music,
        metadata: { ...base.media.music.metadata, mode: "overwrite", nfo: true, json: true },
        artwork: { write: true, format: "jpeg", size: "1200", filename: "cover" },
      },
    },
  };
}

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  jobs = await import("../src/jobs.js");
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

test("the music-enrich job claims an imported album and writes tags and sidecars", async () => {
  const root = path.join(stateDir, "music");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file1 = path.join(albumDir, "01 - First Song.flac");
  const file2 = path.join(albumDir, "02 - Second Song.flac");
  write(
    file1,
    Buffer.concat([
      flac({ TITLE: "First Song", ALBUM: "Blue Album", ALBUMARTIST: "The Band", TRACKNUMBER: "1" }),
      Buffer.from("AUDIO-ONE"),
    ]),
  );
  write(
    file2,
    Buffer.concat([
      flac({ TITLE: "Second Song", ALBUM: "Blue Album", ALBUMARTIST: "The Band", TRACKNUMBER: "2" }),
      Buffer.from("AUDIO-TWO"),
    ]),
  );
  const db = core.db();
  for (const file of [file1, file2]) {
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', 'deezer:700',
               'The Band — Blue Album', ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(NOW, file, fs.statSync(file).size);
  }
  core.enqueueMusicEnrichment({
    catalogKey: CATALOG_KEY,
    subjectId: "deezer:700",
    root,
    at: NOW,
  });
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const handler = jobs.createMusicEnrichHandler({
    provider: fakeProvider(),
    settings: settings(),
    now: () => NOW,
    limit: 5,
  });
  const summary = (await handler({
    now: Date.parse(NOW),
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: (type: string, payload: Record<string, unknown>) => emitted.push({ type, payload }),
  })) as import("../src/jobs.js").MusicEnrichSummary;
  assert.equal(summary.wired, true);
  assert.equal(summary.claimed, 1);
  assert.equal(summary.done, 1);
  assert.equal(summary.failed, 0);
  const row = core.selectMusicEnrichment(CATALOG_KEY);
  assert.equal(row?.status, "done");
  assert.equal(row?.release_mbid, RELEASE_ID);
  const tags = await core.readEmbeddedTags(file1, fs.statSync(file1).size);
  assert.equal(tags?.fields.MUSICBRAINZ_ALBUMID, RELEASE_ID);
  assert.equal(fs.existsSync(path.join(albumDir, "album.nfo")), true);
  assert.equal(fs.existsSync(path.join(albumDir, "album.json")), true);
  assert.equal(fs.existsSync(path.join(albumDir, "cover.jpg")), true);
  assert.equal(emitted.some((event) => event.type === "music.enrich.settled"), true);
  const metadata = core.selectSubjectMetadataByKey(CATALOG_KEY);
  assert.ok(metadata !== null, "enrichment refreshes the album's catalog metadata");
  assert.equal(metadata.state, "local");
  assert.equal(metadata.poster?.kind, "local");
  assert.equal(metadata.poster?.path, path.join(albumDir, "cover.jpg"));

  const second = (await handler({
    now: Date.parse(NOW),
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: () => undefined,
  })) as import("../src/jobs.js").MusicEnrichSummary;
  assert.equal(second.claimed, 0);
});

test("a transient MusicBrainz failure is re-queued with backoff and retried", async () => {
  const root = path.join(stateDir, "music-retry");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file1 = path.join(albumDir, "01 - First Song.flac");
  write(
    file1,
    Buffer.concat([
      flac({ TITLE: "First Song", ALBUM: "Blue Album", ALBUMARTIST: "The Band", TRACKNUMBER: "1" }),
      Buffer.from("AUDIO-RETRY"),
    ]),
  );
  const db = core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', 'deezer:703',
             'The Band — Blue Album', ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(NOW, file1, fs.statSync(file1).size);
  const retryKey = "music:release:deezer:703";
  core.enqueueMusicEnrichment({
    catalogKey: retryKey,
    subjectId: "deezer:703",
    root,
    at: NOW,
  });
  const busyProvider: import("@freebootarr/core").MusicEnrichProvider = {
    ...fakeProvider(),
    searchReleases: async () => {
      throw new core.ProviderError("unavailable", "MusicBrainz is busy (503); it asked to wait", {
        status: 503,
        retryAfterMs: 1_000,
      });
    },
  };
  const context = (at: string) =>
    ({
      now: Date.parse(at),
      signal: new AbortController().signal,
      log: core.NOOP_LOGGER,
      emit: () => undefined,
    }) as unknown as import("@freebootarr/core").JobContext;

  const failing = jobs.createMusicEnrichHandler({
    provider: busyProvider,
    settings: settings(),
    now: () => NOW,
    limit: 5,
  });
  const first = (await failing(context(NOW))) as import("../src/jobs.js").MusicEnrichSummary;
  assert.equal(first.claimed, 1);
  assert.equal(first.failed, 0);
  assert.equal(first.retrying, 1);
  let row = core.selectMusicEnrichment(retryKey);
  assert.equal(row?.status, "pending");
  assert.equal(row?.attempts, 0, "a provider outage is not charged to the album");
  assert.equal(row?.next_attempt_at, "2026-12-16T12:01:00.000Z");
  assert.match(row?.last_error ?? "", /503/);

  const notDue = (await failing(context(NOW))) as import("../src/jobs.js").MusicEnrichSummary;
  assert.equal(notDue.claimed, 0);

  const dueAt = "2026-12-16T12:01:00.000Z";
  const recovering = jobs.createMusicEnrichHandler({
    provider: fakeProvider(),
    settings: settings(),
    now: () => dueAt,
    limit: 5,
  });
  const second = (await recovering(context(dueAt))) as import("../src/jobs.js").MusicEnrichSummary;
  assert.equal(second.claimed, 1);
  assert.equal(second.done, 1);
  assert.equal(second.retrying, 0);
  row = core.selectMusicEnrichment(retryKey);
  assert.equal(row?.status, "done");
  assert.equal(row?.attempts, 1);
  assert.equal(row?.release_mbid, RELEASE_ID);
});

/** Two queued albums with a provider that refuses every search the way the test chooses. */
function queueTwoAlbums(
  name: string,
  failure: () => Error,
): { readonly keys: string[]; readonly handler: ReturnType<Jobs["createMusicEnrichHandler"]> } {
  const root = path.join(stateDir, name);
  const db = core.db();
  const keys: string[] = [];
  for (const index of [1, 2]) {
    const albumDir = path.join(root, `Band ${index}`, `Album ${index}`);
    const file = path.join(albumDir, `01 - Track.flac`);
    write(
      file,
      Buffer.concat([
        flac({
          TITLE: "Track",
          ALBUM: `Album ${index}`,
          ALBUMARTIST: `Band ${index}`,
          TRACKNUMBER: "1",
        }),
        Buffer.from(`AUDIO-${name}-${index}`),
      ]),
    );
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', ?, ?, ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(
      NOW,
      `deezer:${name}:${index}`,
      `Band ${index} — Album ${index}`,
      file,
      fs.statSync(file).size,
    );
    const key = `music:release:deezer:${name}:${index}`;
    keys.push(key);
    core.enqueueMusicEnrichment({
      catalogKey: key,
      subjectId: `deezer:${name}:${index}`,
      root,
      at: NOW,
    });
  }
  const provider: import("@freebootarr/core").MusicEnrichProvider = {
    ...fakeProvider(),
    searchReleases: async () => {
      throw failure();
    },
  };
  return {
    keys,
    handler: jobs.createMusicEnrichHandler({
      provider,
      settings: settings(),
      now: () => NOW,
      limit: 5,
    }),
  };
}

function runSummary(
  handler: ReturnType<Jobs["createMusicEnrichHandler"]>,
): Promise<import("../src/jobs.js").MusicEnrichSummary> {
  return handler({
    now: Date.parse(NOW),
    signal: new AbortController().signal,
    log: core.NOOP_LOGGER,
    emit: () => undefined,
  }) as Promise<
    import("../src/jobs.js").MusicEnrichSummary
  >;
}

test("a throttled outage moves on to the next album without spending attempts", async () => {
  const { keys, handler } = queueTwoAlbums(
    "music-throttled",
    () =>
      new core.ProviderError("unavailable", "MusicBrainz is busy (503); it asked to wait", {
        status: 503,
        retryAfterMs: 1_000,
      }),
  );
  const summary = await runSummary(handler);

  assert.equal(summary.claimed, 2, "the provider named its wait, so the pass asks about the next album");
  assert.equal(summary.retrying, 2);
  assert.equal(summary.failed, 0);
  for (const key of keys) {
    const row = core.selectMusicEnrichment(key);
    assert.equal(row?.status, "pending");
    assert.equal(row?.attempts, 0, `${key} must not spend an attempt on a throttled refusal`);
    assert.equal(row?.next_attempt_at, "2026-12-16T12:01:00.000Z");
  }
});

test("a degraded outage stops the pass so the remaining albums keep their attempts", async () => {
  const { keys, handler } = queueTwoAlbums(
    "music-degraded",
    () =>
      new core.ProviderError("unavailable", "MusicBrainz is unwell (503)", {
        status: 503,
      }),
  );
  const summary = await runSummary(handler);

  assert.equal(summary.claimed, 1, "a 5xx without a Retry-After pauses the queue, so the pass ends");
  assert.equal(summary.retrying, 1);
  assert.equal(summary.failed, 0);
  const [first, second] = keys;
  assert.ok(first && second);
  const handedBack = core.selectMusicEnrichment(first);
  assert.equal(handedBack?.status, "pending");
  assert.equal(handedBack?.attempts, 0);
  assert.equal(handedBack?.next_attempt_at, "2026-12-16T12:01:00.000Z");
  const untouched = core.selectMusicEnrichment(second);
  assert.equal(untouched?.status, "pending");
  assert.equal(untouched?.attempts, 0);
  assert.equal(untouched?.next_attempt_at, null, "the second album was never claimed");
});

test("the enrichment route previews, queues backfill with confirm and lists the queue", async () => {
  const root = path.join(stateDir, "music2");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file1 = path.join(albumDir, "01 - First Song.flac");
  write(
    file1,
    Buffer.concat([
      flac({ TITLE: "First Song", ALBUM: "Blue Album", ALBUMARTIST: "The Band", TRACKNUMBER: "1" }),
      Buffer.from("AUDIO-ONE"),
    ]),
  );
  const db = core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', 'deezer:701',
             'The Band — Blue Album', ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(NOW, file1, fs.statSync(file1).size);
  const { createApp } = await import("../src/app.js");
  const http = await import("node:http");
  const app = createApp({ uiDir: null });
  const server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const configured = await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        updates: [{ key: "media.music.library_root", value: root }],
      }),
    });
    assert.equal(configured.status, 200);
    const post = async (route: string, body: unknown) => {
      const response = await fetch(`${base}${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: (await response.json()) as any };
    };
    const unconfirmed = await post("/api/library/music/enrich", {
      mode: "backfill",
      dryRun: false,
    });
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.data.error.details.code, "confirm-required");

    const preview = await post("/api/library/music/enrich", {
      mode: "backfill",
      catalogKeys: ["music:release:deezer:701"],
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.dryRun, true);
    assert.equal(preview.data.wouldQueue, 1);
    assert.equal(preview.data.queued, 0);

    const queued = await post("/api/library/music/enrich", {
      mode: "backfill",
      dryRun: false,
      confirm: true,
      catalogKeys: ["music:release:deezer:701"],
    });
    assert.equal(queued.status, 200, JSON.stringify(queued.data));
    assert.equal(queued.data.queued, 1);
    const listed = await fetch(`${base}/api/library/music/enrich`).then(async (res) => ({
      status: res.status,
      data: (await res.json()) as any,
    }));
    assert.equal(listed.status, 200);
    assert.equal(listed.data.rows.some((row: any) => row.catalogKey === "music:release:deezer:701" && row.status === "pending"), true);
    assert.equal(listed.data.counts.pending >= 1, true);
    assert.equal(typeof listed.data.albums, "number");
    assert.equal(typeof listed.data.untracked, "number");
    assert.equal(typeof listed.data.writeTags, "boolean");
    assert.equal(typeof listed.data.writeMetadata, "boolean");

    const duplicate = await post("/api/library/music/enrich", { mode: "backfill" });
    assert.equal(duplicate.status, 200, JSON.stringify(duplicate.data));
    assert.equal(duplicate.data.eligible, 0);
    assert.equal(duplicate.data.wouldQueue, 0);
    const requeued = await post("/api/library/music/enrich", {
      mode: "backfill",
      dryRun: false,
      confirm: true,
      requeue: true,
      catalogKeys: ["music:release:deezer:701"],
    });
    assert.equal(requeued.status, 200, JSON.stringify(requeued.data));
    assert.equal(requeued.data.queued, 1);
    const badRequeue = await post("/api/library/music/enrich", {
      mode: "backfill",
      requeue: "yes",
    });
    assert.equal(badRequeue.status, 400);

    core.claimMusicEnrichment("music:release:deezer:701", "review-run", NOW);
    core.finishMusicEnrichment({
      catalogKey: "music:release:deezer:701",
      status: "review",
      at: NOW,
      lastError: "several MusicBrainz releases match with different track lists",
      detail: { reason: "several MusicBrainz releases match with different track lists" },
    });
    const attention = await fetch(`${base}/api/library/music/enrich?attention=true`).then(async (res) => ({
      status: res.status,
      data: (await res.json()) as any,
    }));
    assert.equal(attention.status, 200);
    assert.equal(attention.data.rows.length, 1);
    assert.equal(attention.data.rows[0].catalogKey, "music:release:deezer:701");
    const conflict = await fetch(`${base}/api/library/music/enrich?attention=true&status=review`);
    assert.equal(conflict.status, 400);
    const detail = await fetch(
      `${base}/api/library/catalog/${encodeURIComponent("music:release:deezer:701")}`,
    ).then(async (res) => ({ status: res.status, data: (await res.json()) as any }));
    assert.equal(detail.status, 200);
    assert.equal(detail.data.musicEnrichment.status, "review");

    const missingKey = await post("/api/library/music/enrich", { mode: "album", dryRun: true });
    assert.equal(missingKey.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("the enrichment route runs one album with an injected provider, previewing then applying", async () => {
  const root = path.join(stateDir, "music3");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file1 = path.join(albumDir, "01 - First Song.flac");
  const file2 = path.join(albumDir, "02 - Second Song.flac");
  write(
    file1,
    Buffer.concat([
      flac({ TITLE: "First Song", ALBUM: "Blue Album", ALBUMARTIST: "The Band", TRACKNUMBER: "1" }),
      Buffer.from("AUDIO-ONE"),
    ]),
  );
  write(
    file2,
    Buffer.concat([
      flac({ TITLE: "Second Song", ALBUM: "Blue Album", ALBUMARTIST: "The Band", TRACKNUMBER: "2" }),
      Buffer.from("AUDIO-TWO"),
    ]),
  );
  const db = core.db();
  for (const file of [file1, file2]) {
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', 'deezer:702',
               'The Band — Blue Album', ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(NOW, file, fs.statSync(file).size);
  }
  const written = core.writeSettings(
    [
      { key: "media.music.library_root", value: root },
      { key: "music.write_tags", value: true },
      { key: "library.write_metadata", value: true },
    ],
    "test",
  );
  assert.equal(written.ok, true);
  const { handleLibraryCatalog } = await import("../src/library-catalog.js");
  const { HttpError } = await import("../src/http.js");
  const http = await import("node:http");
  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      try {
        const handled = await handleLibraryCatalog(
          request,
          response,
          url,
          url.pathname,
          request.method ?? "GET",
          {
            groups: () => [],
            now: () => NOW,
            musicEnrichProvider: fakeProvider(),
          } as unknown as import("../src/library-catalog.js").LibraryCatalogDeps,
          "test",
        );
        if (!handled) {
          response.statusCode = 404;
          response.end();
        }
      } catch (error) {
        if (error instanceof HttpError) {
          response.statusCode = error.status;
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ error: { message: error.message, details: error.details } }));
        } else {
          response.statusCode = 500;
          response.end(String(error));
        }
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (body: unknown) => {
    const response = await fetch(`${base}/api/library/music/enrich`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json()) as any };
  };
  try {
    const unconfirmed = await call({
      mode: "album",
      catalogKey: "music:release:deezer:702",
      dryRun: false,
    });
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.data.error.details.code, "confirm-required");

    const preview = await call({
      mode: "album",
      catalogKey: "music:release:deezer:702",
      dryRun: true,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.result.status, "preview");
    assert.equal(fs.existsSync(path.join(albumDir, "cover.jpg")), false);

    const applied = await call({
      mode: "album",
      catalogKey: "music:release:deezer:702",
      dryRun: false,
      confirm: true,
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.data));
    assert.equal(applied.data.result.status, "done");
    assert.equal(applied.data.result.counts.tagsWritten, 2);
    assert.equal(applied.data.result.counts.artifactsWritten, 3);
    assert.equal(typeof applied.data.runId, "string");
    assert.equal(fs.existsSync(path.join(albumDir, "cover.jpg")), true);
    const tags = await core.readEmbeddedTags(file1, fs.statSync(file1).size);
    assert.equal(tags?.fields.MUSICBRAINZ_ALBUMID, RELEASE_ID);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("music enrichment revert previews and restores MP3 tags and sidecars for one album", async () => {
  const root = path.join(stateDir, "music-revert");
  const albumDir = path.join(root, "The Band", "Blue Album (2001)");
  const file1 = path.join(albumDir, "01 - First Song.mp3");
  const file2 = path.join(albumDir, "02 - Second Song.mp3");
  const original1 = mp3(5);
  const original2 = mp3(6);
  write(file1, original1);
  write(file2, original2);
  const catalogKey = "music:release:deezer:705";
  const db = core.db();
  for (const file of [file1, file2]) {
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'music', 'release', 'deezer:705',
               'The Band — Blue Album', ?, ?, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(NOW, file, fs.statSync(file).size);
  }
  const written = core.writeSettings(
    [
      { key: "media.music.library_root", value: root },
      { key: "music.write_tags", value: true },
      { key: "library.write_metadata", value: true },
      { key: "media.music.metadata.nfo", value: true },
      { key: "media.music.metadata.json", value: true },
      { key: "media.music.artwork.write", value: true },
    ],
    "test",
  );
  assert.equal(written.ok, true);
  const { handleLibraryCatalog } = await import("../src/library-catalog.js");
  const { HttpError } = await import("../src/http.js");
  const http = await import("node:http");
  const server = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      try {
        const handled = await handleLibraryCatalog(
          request,
          response,
          url,
          url.pathname,
          request.method ?? "GET",
          {
            groups: () => [],
            now: () => NOW,
            musicEnrichProvider: fakeProvider(),
          } as unknown as import("../src/library-catalog.js").LibraryCatalogDeps,
          "test",
        );
        if (!handled) {
          response.statusCode = 404;
          response.end();
        }
      } catch (error) {
        if (error instanceof HttpError) {
          response.statusCode = error.status;
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ error: { message: error.message, details: error.details } }));
        } else {
          response.statusCode = 500;
          response.end(String(error));
        }
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (route: string, body: unknown) => {
    const response = await fetch(`${base}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json()) as any };
  };
  try {
    const enriched = await post("/api/library/music/enrich", {
      mode: "album",
      catalogKey,
      dryRun: false,
      confirm: true,
    });
    assert.equal(enriched.status, 200, JSON.stringify(enriched.data));
    assert.equal(enriched.data.result.status, "done");
    assert.equal(enriched.data.result.counts.tagsWritten, 2);
    assert.equal(enriched.data.result.counts.artifactsWritten, 3);
    const runId = enriched.data.runId as string;
    assert.equal(typeof runId, "string");
    const queued = core.selectMusicEnrichment(catalogKey);
    assert.equal(queued?.status, "done");
    assert.equal(queued?.run_id, runId);
    assert.equal(fs.readFileSync(file1).equals(original1), false);
    assert.equal(fs.existsSync(path.join(albumDir, "album.nfo")), true);
    assert.equal(fs.existsSync(path.join(albumDir, "cover.jpg")), true);

    const preview = await post("/api/library/music/enrich/revert", {
      catalogKey,
      runId,
      dryRun: true,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(preview.data.dryRun, true);
    assert.equal(preview.data.counts.planned, 5, JSON.stringify(preview.data));
    assert.equal(preview.data.steps.filter((step: { kind: string }) => step.kind === "tag").length, 2);
    assert.equal(fs.readFileSync(file1).equals(original1), false, "preview changes nothing");

    const reverted = await post("/api/library/music/enrich/revert", {
      catalogKey,
      runId,
      dryRun: false,
    });
    assert.equal(reverted.status, 200, JSON.stringify(reverted.data));
    assert.equal(reverted.data.counts.reverted, 5);
    assert.equal(reverted.data.counts.refused, 0);
    assert.equal(fs.readFileSync(file1).equals(original1), true);
    assert.equal(fs.readFileSync(file2).equals(original2), true);
    assert.equal(fs.existsSync(path.join(albumDir, "album.nfo")), false);
    assert.equal(fs.existsSync(path.join(albumDir, "album.json")), false);
    assert.equal(fs.existsSync(path.join(albumDir, "cover.jpg")), false);
    assert.equal(core.selectMusicEnrichment(catalogKey), null);

    const again = await post("/api/library/music/enrich", {
      mode: "album",
      catalogKey,
      dryRun: false,
      confirm: true,
    });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    const secondRunId = again.data.runId as string;
    await core.writeTags(file1, { TITLE: "Edited By Hand" });
    const stale = await post("/api/library/music/enrich/revert", {
      catalogKey,
      runId: secondRunId,
      dryRun: true,
    });
    assert.equal(stale.status, 200, JSON.stringify(stale.data));
    const staleSteps = stale.data.steps as {
      kind: string;
      path: string;
      outcome: string;
      reason: string | null;
    }[];
    const edited = staleSteps.find((step) => step.kind === "tag" && step.path === file1);
    assert.equal(edited?.outcome, "refused");
    assert.equal(edited?.reason, "changed-since-write");
    const untouched = staleSteps.find((step) => step.kind === "tag" && step.path === file2);
    assert.equal(untouched?.outcome, "planned");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
