/**
 * NFO/artwork writing over HTTP: preview is read-only, the switch and confirm
 * are separate refusals, existing targets are backed up before the atomic write,
 * and the journaled run can be undone through the same route family.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const at = "2026-12-14T12:00:00.000Z";
const key = "movie:movie:tmdb:603";

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00,
]);

function seed(app: E2eApp): {
  root: string;
  directory: string;
  file: string;
  nfo: string;
  poster: string;
  original: Buffer;
} {
  const root = path.join(app.stateDir, "movies");
  const directory = path.join(root, "The Matrix (1999)");
  const file = path.join(directory, "The Matrix (1999).mkv");
  const nfo = path.join(directory, "The Matrix (1999).nfo");
  const poster = path.join(directory, "The Matrix (1999)-poster.png");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(file, "video");
  fs.writeFileSync(nfo, "<movie><title>Old title</title></movie>\n");
  const original = fs.readFileSync(nfo);
  app.core.writeSettings([{ key: "media.movie.library_root", value: root }], "test");
  const db = app.core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
             'The Matrix', ?, 5, 'adopted', ?, NULL, NULL, NULL)`,
  ).run(at, file, JSON.stringify({ label: "bluray-1080p", rank: 8 }));
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
        provider, provider_id, poster_ref_json, backdrop_ref_json, details_json,
        artwork_refs_json, local_nfo_path, local_art_json, provenance_json, state,
        fetched_at_ms, updated_at_ms)
     VALUES (?, 'movie', 'movie', 'tmdb:603', 'The Matrix', NULL, 1999,
             'A hacker learns the truth.', 'tmdb', '603', ?, NULL, ?,
             ?, NULL, '[]', '{"name":"tmdb"}', 'online', epoch_ms(?), epoch_ms(?))`,
  ).run(
    key,
    JSON.stringify({
      kind: "provider",
      provider: "tmdb",
      path: "/poster.jpg",
      size: "w342",
      source: "tmdb",
    }),
    JSON.stringify({
      originalTitle: "The Matrix",
      tagline: "Welcome to the Real World.",
      releaseDate: "1999-03-31",
      endDate: null,
      status: "Released",
      homepage: null,
      certification: "R",
      runtimeMinutes: 136,
      rating: { value: 8.2, votes: 25000 },
      genres: ["Action"],
      countries: ["United States of America"],
      studios: ["Warner Bros."],
      keywords: ["cyberpunk"],
      directors: ["Lana Wachowski"],
      writers: ["Lilly Wachowski"],
      creators: [],
      cast: [
        {
          id: "6384",
          name: "Keanu Reeves",
          character: "Neo",
          order: 0,
          profilePath: "/keanu.jpg",
        },
      ],
      collection: null,
      seasons: [],
      imdbId: "tt0133093",
      tvdbId: null,
    }),
    JSON.stringify([
      {
        kind: "poster",
        ref: { kind: "provider", provider: "tmdb", path: "/poster.jpg", size: "original", source: "tmdb" },
      },
      {
        kind: "backdrop",
        ref: { kind: "provider", provider: "tmdb", path: "/fanart.jpg", size: "original", source: "tmdb" },
      },
      {
        kind: "logo",
        ref: { kind: "provider", provider: "tmdb", path: "/logo.png", size: "original", source: "tmdb" },
      },
    ]),
    at,
    at,
  );
  return { root, directory, file, nfo, poster, original };
}

test("metadata writes preview, gate on the switch and confirm, back up, and undo over HTTP", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const fixture = seed(app);
  for (const ref of [
    { provider: "tmdb", path: "/poster.jpg", size: "original" },
    { provider: "tmdb", path: "/fanart.jpg", size: "original" },
    { provider: "tmdb", path: "/logo.png", size: "original" },
    { provider: "tmdb", path: "/keanu.jpg", size: "h632" },
  ]) {
    const stored = await app.core.storeArtworkBytes(ref, PNG);
    assert.ok(stored, `the artwork cache fixture for ${ref.path} was stored`);
  }

  const preview = await postJson(app, "/api/library/metadata/write", { dryRun: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.runId, null);
  assert.equal(preview.body.writeMetadata, false);
  assert.equal(preview.body.planned, 5);
  assert.equal(preview.body.written, 0);
  assert.deepEqual(
    preview.body.items.map((item: { kind: string }) => item.kind).sort(),
    ["actor", "backdrop", "logo", "nfo", "poster"],
  );
  assert.ok(fs.readFileSync(fixture.nfo).equals(fixture.original));
  assert.equal(fs.existsSync(fixture.poster), false);

  const noArt = await postJson(app, "/api/library/metadata/write", {
    dryRun: true,
    includeArtwork: false,
  });
  assert.equal(noArt.body.planned, 1);

  const disabled = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
  });
  assert.equal(disabled.status, 409);
  assert.equal(disabled.body.error.details.code, "metadata-writes-disabled");

  await patchJson(app, "/api/settings", {
    updates: [{ key: "library.write_metadata", value: true }],
  });

  const unconfirmed = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
  });
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.body.error.details.code, "confirm-required");

  const applied = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.written, 5);
  assert.equal(applied.body.failed, 0);
  assert.ok(typeof applied.body.runId === "string" && applied.body.runId.length > 0);
  const nfoItem = applied.body.items.find((item: { kind: string }) => item.kind === "nfo");
  const posterItem = applied.body.items.find((item: { kind: string }) => item.kind === "poster");
  assert.ok(fs.readFileSync(nfoItem.backupPath).equals(fixture.original));
  assert.ok(fs.readFileSync(fixture.poster).equals(PNG));
  assert.ok(fs.existsSync(path.join(fixture.directory, "The Matrix (1999)-fanart.png")));
  assert.ok(fs.existsSync(path.join(fixture.directory, "The Matrix (1999)-clearlogo.png")));
  const nfoText = fs.readFileSync(fixture.nfo, "utf8");
  assert.match(nfoText, /<title>The Matrix<\/title>/);
  assert.match(nfoText, /<tmdbid>603<\/tmdbid>/);
  assert.match(nfoText, /<name>Keanu Reeves<\/name>/);
  assert.match(nfoText, /<role>Neo<\/role>/);
  const actorTarget = path.join(fixture.root, ".actors", "Keanu Reeves.jpg");
  assert.ok(fs.existsSync(actorTarget));
  assert.ok(nfoText.includes(`<thumb>${actorTarget}</thumb>`));
  assert.match(nfoText, /<director>Lana Wachowski<\/director>/);
  assert.match(nfoText, /<mpaa>R<\/mpaa>/);
  assert.equal(posterItem.backupPath, null);

  const second = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.skipped, 5);
  assert.equal(second.body.runId, null);

  const undoPreview = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: true },
  );
  assert.equal(undoPreview.status, 200);
  assert.equal(undoPreview.body.counts.undone, 0);
  assert.equal(undoPreview.body.counts.refused, 0);
  assert.equal(undoPreview.body.steps.length, 5);

  const undone = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: false },
  );
  assert.equal(undone.status, 200);
  assert.equal(undone.body.counts.undone, 5);
  assert.equal(undone.body.counts.refused, 0);
  assert.ok(fs.readFileSync(fixture.nfo).equals(fixture.original));
  assert.equal(fs.existsSync(fixture.poster), false);
  assert.equal(fs.existsSync(actorTarget), false);
  assert.equal(fs.existsSync(path.join(fixture.directory, "The Matrix (1999)-fanart.png")), false);
  assert.equal(fs.existsSync(path.join(fixture.directory, "The Matrix (1999)-clearlogo.png")), false);
  assert.equal(fs.existsSync(nfoItem.backupPath), false);

  const repeat = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: false },
  );
  assert.equal(repeat.status, 200);
  assert.equal(repeat.body.steps.length, 0);
  assert.equal(repeat.body.counts.undone, 0);

  assert.equal((await callJson(app, "/api/library/metadata")).status, 200);
  assert.ok(app.core.listEvents({ type: "library.metadata.written", limit: 10 }).length >= 2);
});

test("the Plex layout setting changes the written movie artwork layout over HTTP", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const fixture = seed(app);
  for (const ref of [
    { provider: "tmdb", path: "/poster.jpg", size: "original" },
    { provider: "tmdb", path: "/fanart.jpg", size: "original" },
    { provider: "tmdb", path: "/logo.png", size: "original" },
    { provider: "tmdb", path: "/keanu.jpg", size: "h632" },
  ]) {
    await app.core.storeArtworkBytes(ref, PNG);
  }
  await patchJson(app, "/api/settings", {
    updates: [
      { key: "library.write_metadata", value: true },
      { key: "media.movie.metadata.layout", value: "plex" },
    ],
  });
  const applied = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.failed, 0);
  assert.ok(fs.existsSync(path.join(fixture.directory, "poster.png")));
  assert.ok(fs.existsSync(path.join(fixture.directory, "fanart.png")));
  assert.ok(fs.existsSync(path.join(fixture.directory, "clearlogo.png")));
  assert.equal(fs.existsSync(path.join(fixture.directory, "The Matrix (1999)-poster.png")), false);
});

test("the Plex TV layout writes an episode NFO for every episode beyond the representative-file bound", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const root = path.join(app.stateDir, "tv");
  const seriesDir = path.join(root, "Signal Show (2024)");
  const seasonDir = path.join(seriesDir, "Season 01");
  fs.mkdirSync(seasonDir, { recursive: true });
  const db = app.core.db();
  const episodes = Array.from({ length: 22 }, (_, index) => {
    const episodeNumber = index + 1;
    const file = path.join(
      seasonDir,
      `Signal Show - S01E${String(episodeNumber).padStart(2, "0")}.mkv`,
    );
    fs.writeFileSync(file, "video");
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'tv', 'episode', ?, 'Signal Show', ?, 5,
               'adopted', ?, NULL, NULL, NULL)`,
    ).run(
      at,
      `tmdb:456:s01e${String(episodeNumber).padStart(2, "0")}`,
      file,
      JSON.stringify({ label: "webdl-1080p", rank: 6 }),
    );
    return {
      seriesId: "456",
      seasonNumber: 1,
      episodeNumber,
      id: String(70000 + episodeNumber),
      title: `Episode ${episodeNumber}`,
      overview: `Plot ${episodeNumber}.`,
      airDate: "2024-01-01",
      runtimeMinutes: 45,
      still: null,
    };
  });
  app.core.writeSettings(
    [
      { key: "media.tv.library_root", value: root },
      { key: "library.write_metadata", value: true },
      { key: "media.tv.metadata.layout", value: "plex" },
    ],
    "test",
  );
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
        provider, provider_id, poster_ref_json, backdrop_ref_json, details_json,
        artwork_refs_json, local_nfo_path, local_art_json, provenance_json, state,
        fetched_at_ms, updated_at_ms)
     VALUES (?, 'tv', 'series', 'tmdb:456', 'Signal Show', NULL, 2024, 'A show.',
             'tmdb', '456', NULL, NULL, ?, '[]', NULL, '[]', '{}', 'online', epoch_ms(?), epoch_ms(?))`,
  ).run(
    "tv:series:tmdb:456",
    JSON.stringify({
      originalTitle: "Signal Show",
      tagline: null,
      releaseDate: "2024-01-01",
      endDate: null,
      status: "Returning Series",
      homepage: null,
      certification: null,
      runtimeMinutes: 45,
      rating: null,
      genres: [],
      countries: [],
      studios: [],
      keywords: [],
      directors: [],
      writers: [],
      creators: [],
      cast: [],
      collection: null,
      seasons: [
        {
          seriesId: "456",
          seasonNumber: 1,
          name: "Season 1",
          overview: null,
          airDate: "2024-01-01",
          episodeCount: 22,
          poster: null,
          episodes,
        },
      ],
      imdbId: null,
      tvdbId: null,
    }),
    at,
    at,
  );

  const preview = await postJson(app, "/api/library/metadata/write", {
    dryRun: true,
    includeArtwork: false,
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.planned, 23);
  const applied = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
    includeArtwork: false,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.written, 23);
  assert.equal(applied.body.failed, 0);
  assert.ok(fs.existsSync(path.join(seriesDir, "tvshow.nfo")));
  for (let episodeNumber = 1; episodeNumber <= 22; episodeNumber += 1) {
    const episodeNfo = path.join(
      seasonDir,
      `Signal Show - S01E${String(episodeNumber).padStart(2, "0")}.nfo`,
    );
    assert.ok(fs.existsSync(episodeNfo), `missing ${episodeNfo}`);
  }
  assert.match(
    fs.readFileSync(path.join(seasonDir, "Signal Show - S01E22.nfo"), "utf8"),
    /<episode>22<\/episode>/,
  );
});

test("an undo refuses a file that changed after the write and bad bodies are refused", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const fixture = seed(app);
  await patchJson(app, "/api/settings", {
    updates: [{ key: "library.write_metadata", value: true }],
  });
  const applied = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
    includeArtwork: false,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.written, 1);
  fs.writeFileSync(fixture.nfo, "<movie><title>Edited by a person</title></movie>\n");

  const refused = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: false },
  );
  assert.equal(refused.status, 200);
  assert.equal(refused.body.counts.undone, 0);
  assert.equal(refused.body.counts.refused, 1);
  assert.equal(refused.body.steps[0].reason, "changed-since-write");
  assert.match(fs.readFileSync(fixture.nfo, "utf8"), /Edited by a person/);

  assert.equal((await postJson(app, "/api/library/metadata/write", { limit: 0 })).status, 400);
  assert.equal(
    (await postJson(app, "/api/library/metadata/write", { mediaType: "book" })).status,
    400,
  );
  assert.equal(
    (await postJson(app, "/api/library/metadata/write/not-a-run/undo", {})).status,
    404,
  );
});

test("an undo can be scoped to one title when the run covered a library", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const fixture = seed(app);
  // A second movie in the same root, so one refresh-style run writes both.
  const otherDir = path.join(fixture.root, "Other Film (2001)");
  const otherFile = path.join(otherDir, "Other Film (2001).mkv");
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(otherFile, "video");
  const db = app.core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:604',
             'Other Film', ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(at, otherFile);
  const otherKey = "movie:movie:tmdb:604";
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
        provider, provider_id, poster_ref_json, backdrop_ref_json, details_json,
        artwork_refs_json, local_nfo_path, local_art_json, provenance_json, state,
        fetched_at_ms, updated_at_ms)
     SELECT ?, media_type, subject_kind, 'tmdb:604', 'Other Film', NULL, 2001, overview,
            provider, '604', poster_ref_json, backdrop_ref_json, details_json,
            '[]', NULL, '[]', provenance_json, state, fetched_at_ms, updated_at_ms
       FROM subject_metadata WHERE catalog_key = ?`,
  ).run(otherKey, key);
  await patchJson(app, "/api/settings", {
    updates: [{ key: "library.write_metadata", value: true }],
  });

  const applied = await postJson(app, "/api/library/metadata/write", {
    dryRun: false,
    confirm: true,
    includeArtwork: false,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.written, 2, "one NFO per movie in the single run");
  const otherNfo = path.join(otherDir, "Other Film (2001).nfo");
  assert.ok(fs.existsSync(otherNfo));

  const bad = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: true, catalogKey: "" },
  );
  assert.equal(bad.status, 400);

  const scopedPreview = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: true, catalogKey: key },
  );
  assert.equal(scopedPreview.status, 200);
  assert.equal(scopedPreview.body.steps.length, 1);
  assert.equal(scopedPreview.body.steps[0].catalogKey, key);

  const scoped = await postJson(
    app,
    `/api/library/metadata/write/${encodeURIComponent(applied.body.runId)}/undo`,
    { dryRun: false, catalogKey: key },
  );
  assert.equal(scoped.status, 200);
  assert.equal(scoped.body.counts.undone, 1);
  assert.ok(fs.readFileSync(fixture.nfo).equals(fixture.original), "the scoped title is restored");
  assert.equal(fs.existsSync(otherNfo), true, "the other title in the same run is untouched");
});
