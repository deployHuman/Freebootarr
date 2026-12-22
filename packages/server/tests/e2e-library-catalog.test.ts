/**
 * The catalog over HTTP: a title is a projection of a placement, a policy can
 * change without touching the file, and a review candidate is decided in place.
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

const at = "2026-12-11T12:00:00.000Z";
const key = "movie:movie:tmdb:603";

function seed(app: E2eApp): void {
  const db = app.core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
             'The Matrix', '/library/The Matrix (1999)/The Matrix.mkv', 1024,
             'adopted', ?, '{}', NULL, NULL)`,
  ).run(at, JSON.stringify({ label: "bluray-1080p", rank: 8 }));
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
        provider, provider_id, poster_ref_json, backdrop_ref_json, local_nfo_path,
        local_art_json, provenance_json, state, fetched_at_ms, updated_at_ms)
     VALUES (?, 'movie', 'movie', 'tmdb:603', 'The Matrix', NULL, 1999,
             'A hacker learns the truth.', 'tmdb', '603', ?, NULL, NULL,
             '[]', '{"name":"tmdb"}', 'online', epoch_ms(?), epoch_ms(?))`,
  ).run(
    key,
    JSON.stringify({ kind: "provider", provider: "tmdb", id: "603", size: "w342", source: "tmdb" }),
    at,
    at,
  );
  db.prepare(
    `INSERT INTO metadata_candidates
       (catalog_key, media_type, subject_name, provider, provider_id, kind, name,
        original_title, overview, poster_path, year, score, source, evidence_json, state,
        created_at_ms)
     VALUES (?, 'movie', 'The Matrix', 'tmdb', '603', 'movie', 'The Matrix',
             'The Matrix', 'A hacker learns the truth.', '/matrix.jpg', 1999, 0.98,
             'local', '{"nfo":"tmdbid"}', 'pending', epoch_ms(?))`,
  ).run(key, at);
}

test("the catalog groups a placement into a title and reads it back", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);

  const list = await callJson(app, "/api/library/catalog");
  assert.equal(list.status, 200);
  assert.equal(list.body.titles.length, 1);
  assert.equal(list.body.titles[0].catalogKey, key);
  assert.equal(list.body.titles[0].name, "The Matrix");
  assert.equal(list.body.titles[0].status, "owned");
  assert.equal(list.body.titles[0].fileCount, 1);
  assert.equal(list.body.titles[0].poster.kind, "provider");
  assert.deepEqual(list.body.counts, {
    titles: 1,
    owned: 1,
    partial: 0,
    wanted: 0,
    missing: 0,
    never: 0,
  });

  const detail = await callJson(app, `/api/library/catalog/${encodeURIComponent(key)}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.title.name, "The Matrix");
  assert.equal(detail.body.files.length, 1);
  assert.equal(detail.body.files[0].quality.label, "bluray-1080p");
  assert.equal(detail.body.candidates.length, 1);

  assert.equal((await callJson(app, "/api/library/catalog/not-a-key")).status, 404);
});

test("a title's cached metadata feeds the rich detail view and extra artwork kinds", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);
  const details = {
    originalTitle: "The Matrix",
    tagline: "Welcome to the Real World.",
    certification: "R",
    releaseDate: "1999-03-31",
    endDate: null,
    status: "Released",
    homepage: "https://www.warnerbros.com/movies/matrix",
    runtimeMinutes: 136,
    rating: { value: 8.2, votes: 24000 },
    genres: ["Action", "Science Fiction"],
    countries: ["United States of America"],
    studios: ["Warner Bros."],
    directors: ["Lana Wachowski", "Lilly Wachowski"],
    writers: ["Lana Wachowski"],
    creators: [],
    keywords: ["simulation"],
    cast: [{
      id: "2",
      name: "Keanu Reeves",
      character: "Neo",
      order: 0,
      profilePath: "/keanu.jpg",
    }],
    seasons: [],
    collection: { id: "2344", name: "The Matrix Collection", overview: null },
    imdbId: "tt0133093",
    tvdbId: null,
  };
  const artworkRefs = [
    { kind: "poster", ref: { kind: "provider", provider: "tmdb", path: "/matrix.jpg", size: "original" } },
    { kind: "backdrop", ref: { kind: "provider", provider: "tmdb", path: "/matrix-backdrop.jpg", size: "original" } },
    { kind: "backdrop", ref: { kind: "provider", provider: "tmdb", path: "/extra-backdrop.jpg", size: "original" } },
    { kind: "logo", ref: { kind: "provider", provider: "tmdb", path: "/logo.png", size: "original" } },
    { kind: "banner", ref: { kind: "provider", provider: "fanarttv", path: "https://assets.fanart.tv/fanart/movies/603/banner.jpg", size: "original" } },
  ];
  app.core.db()
    .prepare(
      `UPDATE subject_metadata
          SET backdrop_ref_json = ?, details_json = ?, artwork_refs_json = ?
        WHERE catalog_key = ?`,
    )
    .run(
      JSON.stringify({ kind: "provider", provider: "tmdb", path: "/matrix-backdrop.jpg", size: "original" }),
      JSON.stringify(details),
      JSON.stringify(artworkRefs),
      key,
    );

  const detail = await callJson(app, `/api/library/catalog/${encodeURIComponent(key)}`);
  assert.equal(detail.status, 200);
  const metadata = detail.body.metadata;
  assert.equal(metadata.tagline, "Welcome to the Real World.");
  assert.equal(metadata.certification, "R");
  assert.equal(metadata.status, "Released");
  assert.equal(metadata.homepage, "https://www.warnerbros.com/movies/matrix");
  assert.equal(metadata.runtimeMinutes, 136);
  assert.deepEqual(metadata.rating, { value: 8.2, votes: 24000 });
  assert.deepEqual(metadata.genres, ["Action", "Science Fiction"]);
  assert.deepEqual(metadata.directors, ["Lana Wachowski", "Lilly Wachowski"]);
  assert.deepEqual(metadata.studios, ["Warner Bros."]);
  assert.deepEqual(metadata.countries, ["United States of America"]);
  assert.deepEqual(metadata.keywords, ["simulation"]);
  assert.deepEqual(metadata.cast, [{
    id: "2",
    name: "Keanu Reeves",
    character: "Neo",
    order: 0,
    profilePath: "/keanu.jpg",
  }]);
  assert.deepEqual(metadata.collection, { id: "2344", name: "The Matrix Collection", overview: null });
  assert.equal(metadata.imdbId, "tt0133093");
  assert.equal(metadata.tmdbId, "603");
  assert.equal(metadata.tvdbId, null);
  assert.deepEqual(metadata.artworkRefs, [
    { kind: "poster", provider: "tmdb", path: "/matrix.jpg", size: "original" },
    { kind: "backdrop", provider: "tmdb", path: "/matrix-backdrop.jpg", size: "original" },
    { kind: "backdrop", provider: "tmdb", path: "/extra-backdrop.jpg", size: "original" },
    { kind: "logo", provider: "tmdb", path: "/logo.png", size: "original" },
    {
      kind: "banner",
      provider: "fanarttv",
      path: "https://assets.fanart.tv/fanart/movies/603/banner.jpg",
      size: "original",
    },
  ]);

  const redirect = async (path: string) =>
    fetch(`${app.base}${path}`, { redirect: "manual" });
  const primaryBackdrop = await redirect(`/api/artwork/${encodeURIComponent(key)}/backdrop`);
  assert.equal(primaryBackdrop.status, 302);
  assert.equal(primaryBackdrop.headers.get("location"), "https://image.tmdb.org/t/p/original/matrix-backdrop.jpg");
  const extraBackdrop = await redirect(`/api/artwork/${encodeURIComponent(key)}/backdrop/1`);
  assert.equal(extraBackdrop.status, 302);
  assert.equal(extraBackdrop.headers.get("location"), "https://image.tmdb.org/t/p/original/extra-backdrop.jpg");
  const logo = await redirect(`/api/artwork/${encodeURIComponent(key)}/logo`);
  assert.equal(logo.status, 302);
  assert.equal(logo.headers.get("location"), "https://image.tmdb.org/t/p/original/logo.png");
  const banner = await redirect(`/api/artwork/${encodeURIComponent(key)}/banner`);
  assert.equal(banner.status, 302);
  assert.equal(banner.headers.get("location"), "https://assets.fanart.tv/fanart/movies/603/banner.jpg");
  assert.equal((await redirect(`/api/artwork/${encodeURIComponent(key)}/logo/4`)).status, 404);
});

test("sidecar rows stay in the ledger but not a title's files or count", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);
  const insertSidecar = app.core.db().prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
             'The Matrix', ?, ?, 'adopted', NULL, '{}', NULL, NULL)`,
  );
  insertSidecar.run(at, "/library/The Matrix (1999)/The Matrix (1999).nfo", 12);
  insertSidecar.run(at, "/library/The Matrix (1999)/poster.jpg", 34);

  const list = await callJson(app, "/api/library/catalog");
  assert.equal(list.status, 200);
  assert.equal(list.body.titles[0].fileCount, 1);
  assert.equal(list.body.titles[0].totalBytes, 1024);

  const detail = await callJson(app, `/api/library/catalog/${encodeURIComponent(key)}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.files.length, 1);
  assert.match(detail.body.files[0].path, /The Matrix\.mkv$/);

  const ledger = await callJson(app, "/api/library?text=The%20Matrix");
  assert.equal(ledger.status, 200);
  assert.equal(ledger.body.entries.length, 3, "the full ledger keeps every placed file");
});

test("the collection filters by file presence before pagination, including never-tracked files", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);
  const unowned = "movie:movie:tmdb:100";
  app.core.db().prepare(
    `INSERT INTO subject_policies
       (catalog_key, media_type, subject_kind, subject_id, tracking, favourite, priority,
        origin, reason, created_at_ms, updated_at_ms, updated_by)
     VALUES (?, 'movie', 'movie', 'tmdb:100', 'never', 0, 0, 'manual', NULL, epoch_ms(?), epoch_ms(?), 'test')`,
  ).run(unowned, at, at);
  app.core.db().prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, state, updated_at_ms)
     VALUES (?, 'movie', 'movie', 'tmdb:100', 'A title before The Matrix', 'local', epoch_ms(?))`,
  ).run(unowned, at);
  const changed = await patchJson(app, `/api/library/policy/${encodeURIComponent(key)}`, { tracking: "never" });
  assert.equal(changed.status, 200);
  const full = await callJson(app, "/api/library/catalog?withFiles=false&status=never&sort=title");
  assert.equal(full.body.titles.length, 2);
  assert.equal(full.body.titles[0].catalogKey, unowned);
  const collection = await callJson(app, "/api/library/catalog?withFiles=true&status=never&sort=title&limit=1");
  assert.equal(collection.status, 200);
  assert.equal(collection.body.titles.length, 1);
  assert.equal(collection.body.titles[0].catalogKey, key);
  const next = await callJson(app, "/api/library/catalog?withFiles=true&status=never&limit=1&offset=1");
  assert.equal(next.body.page.returned, 0);
  assert.equal((await callJson(app, "/api/library/catalog?withFiles=maybe")).status, 400);
});

test("a never policy changes the card without removing the file", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);

  const changed = await patchJson(app, `/api/library/policy/${encodeURIComponent(key)}`, {
    tracking: "never",
    favourite: true,
    priority: 4,
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.before, null);
  assert.equal(changed.body.policy.tracking, "never");
  assert.equal(changed.body.policy.favourite, true);

  const list = await callJson(app, "/api/library/catalog");
  assert.equal(list.body.titles[0].status, "never");
  assert.equal(list.body.titles[0].tracking, "never");
  assert.equal(list.body.titles[0].fileCount, 1);

  const stillThere = await callJson(app, "/api/library");
  assert.equal(stillThere.body.entries.length, 1);

  const second = await patchJson(app, `/api/library/policy/${encodeURIComponent(key)}`, {
    tracking: "owned",
  });
  assert.equal(second.body.before.tracking, "never");
  assert.equal(second.body.policy.tracking, "owned");
});

test("forward tracking is refused for a film and accepted for a series", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);
  const seriesKey = "tv:series:tmdb:456";
  const db = app.core.db();
  db.prepare("INSERT INTO subjects(catalog_key) VALUES (?)").run(seriesKey);
  db.prepare(
    `INSERT INTO subject_policies
       (catalog_key, media_type, subject_kind, subject_id, tracking, favourite, priority,
        origin, reason, created_at_ms, updated_at_ms, updated_by)
     VALUES (?, 'tv', 'series', 'tmdb:456', 'owned', 0, 0, 'manual', NULL, epoch_ms(?), epoch_ms(?), 'test')`,
  ).run(seriesKey, at, at);

  const refused = await patchJson(app, `/api/library/policy/${encodeURIComponent(key)}`, {
    tracking: "future",
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error.message, /only for TV series/);

  const accepted = await patchJson(app, `/api/library/policy/${encodeURIComponent(seriesKey)}`, {
    tracking: "future",
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.policy.tracking, "future");

  const movieAll = await patchJson(app, `/api/library/policy/${encodeURIComponent(key)}`, {
    tracking: "all",
  });
  assert.equal(movieAll.status, 200);
  assert.equal(movieAll.body.policy.tracking, "all");
});

test("a refresh of a small page keeps going until the catalogue is covered", async (t) => {
  // The catalogue is ordered by `last_added_at`, which does not move, so one
  // batch is the newest N titles every time and everything past it is never
  // looked at. The paging cursor must advance by the page's own size: reading it
  // back off the merged report advances by the running total, which skips
  // subjects while reporting full coverage.
  const app = await startE2eApp();
  t.after(() => app.close());
  const root = path.join(app.stateDir, "movies");
  const db = app.core.db();
  app.core.writeSettings([{ key: "media.movie.library_root", value: root }], "test");
  const movies = [
    { id: "101", title: "First", year: 2001 },
    { id: "102", title: "Second", year: 2002 },
    { id: "103", title: "Third", year: 2003 },
  ];
  for (const movie of movies) {
    const dir = path.join(root, `${movie.title} (${movie.year})`);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${movie.title}.mkv`);
    fs.writeFileSync(file, "video");
    fs.writeFileSync(
      path.join(dir, "movie.nfo"),
      [
        "<movie>",
        `  <title>${movie.title}</title>`,
        `  <year>${movie.year}</year>`,
        "  <plot>Local facts only.</plot>",
        `  <uniqueid type="tmdb">${movie.id}</uniqueid>`,
        "</movie>",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(dir, "poster.jpg"), "not-an-image");
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', ?, ?, ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(at, `tmdb:${movie.id}`, movie.title, file);
  }

  const swept = await postJson(app, "/api/library/metadata/refresh", { limit: 1 });
  assert.equal(swept.status, 200);
  assert.equal(swept.body.scanned, 3, "every title was visited, not just the newest page");
  assert.equal(swept.body.local, 3);
  assert.equal(swept.body.complete, true, "and the caller is told there is nothing left");
  assert.equal(swept.body.nextOffset, null);
  assert.equal(swept.body.write.enabled, false, "the write switch is off by default");
  assert.equal(swept.body.write.complete, true);

  const summary = await callJson(app, "/api/library/metadata");
  assert.equal(summary.body.counts.local, 3, "and all three were actually written");
});

test("a rejected API key fails the refresh after one provider request and records the error", async (t) => {
  let calls = 0;
  const app = await startE2eApp({
    env: { FREEBOOTARR_TMDB_API_KEY: "" },
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "tmdb",
            new core.TmdbProvider({
              apiKey: "bad-key",
              requestIntervalMs: 0,
              cacheTtlMs: 0,
              fetch: async () => {
                calls += 1;
                return new Response(
                  JSON.stringify({ status_message: "Invalid API key" }),
                  { status: 401, headers: { "content-type": "application/json" } },
                );
              },
            }),
          ],
        ]),
      },
    }),
  });
  t.after(() => app.close());
  const db = app.core.db();
  for (const [id, title] of [["101", "First"], ["102", "Second"]] as const) {
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', ?, ?, ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(at, `tmdb:${id}`, title, `/library/${title}.mkv`);
  }

  const response = await postJson(app, "/api/library/metadata/refresh", {});
  assert.equal(response.status, 502);
  assert.match(response.body.error.message, /Metadata refresh stopped/);
  assert.match(response.body.error.message, /Settings → Connections → Metadata/);
  assert.equal(calls, 1, "the refused credential is not retried for every title");
  const run = db
    .prepare("SELECT state, reason FROM metadata_refresh_runs ORDER BY started_at DESC LIMIT 1")
    .get() as unknown as { state: string; reason: string | null } | undefined;
  assert.equal(run?.state, "failed");
  assert.match(run?.reason ?? "", /Metadata refresh stopped/);
});

test("a streamed metadata refresh reports the current title, running totals and the final report", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const root = path.join(app.stateDir, "movies");
  const db = app.core.db();
  app.core.writeSettings([{ key: "media.movie.library_root", value: root }], "test");
  for (const movie of [
    { id: "201", title: "First Film" },
    { id: "202", title: "Second Film" },
    { id: "203", title: "Third Film" },
  ]) {
    const dir = path.join(root, movie.title);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${movie.title}.mkv`);
    fs.writeFileSync(file, "video");
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', ?, ?, ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(at, `tmdb:${movie.id}`, movie.title, file);
  }

  const response = await fetch(`${app.base}/api/library/metadata/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ limit: 1 }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/x-ndjson/);
  const lines = (await response.text())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

  const started = lines.find((line) => line.type === "started");
  assert.equal(started?.total, 3, "the whole sweep size is known before the first title");
  assert.equal(started?.catalogTotal, 3);

  const progress = lines.filter((line) => line.type === "progress");
  const starts = progress.filter((line) => line.phase === "start");
  assert.deepEqual(
    starts.map((line) => (line.current as { name: string }).name),
    ["First Film", "Second Film", "Third Film"],
    "each title being looked up is named while the sweep runs",
  );
  const done = progress.filter((line) => line.phase === "done");
  assert.deepEqual(done.map((line) => line.done), [1, 2, 3]);
  assert.deepEqual(done.at(-1)?.counts, {
    local: 0,
    online: 0,
    review: 0,
    missing: 3,
    skipped: 0,
    errors: 0,
  });

  const report = lines.find((line) => line.type === "report");
  assert.ok(report, "the same request ends with the final report");
  assert.equal((report.report as { scanned: number }).scanned, 3);
  assert.equal((report.report as { write: { enabled: boolean } }).write.enabled, false);
});

test("an active refresh is reported in the summary and a second refresh is refused", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let firstLookup = true;
  const app = await startE2eApp({
    env: { FREEBOOTARR_TMDB_API_KEY: "" },
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "tmdb",
            new core.TmdbProvider({
              apiKey: "test-key",
              requestIntervalMs: 0,
              cacheTtlMs: 0,
              fetch: async () => {
                if (firstLookup) {
                  firstLookup = false;
                  markStarted();
                }
                await gate;
                return new Response(JSON.stringify({ results: [] }), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                });
              },
            }),
          ],
        ]),
      },
    }),
  });
  t.after(async () => {
    release();
    await app.close();
  });
  const root = path.join(app.stateDir, "movies");
  const db = app.core.db();
  app.core.writeSettings([{ key: "media.movie.library_root", value: root }], "test");
  for (const movie of [
    { id: "301", title: "First Film" },
    { id: "302", title: "Second Film" },
  ]) {
    const dir = path.join(root, movie.title);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${movie.title}.mkv`);
    fs.writeFileSync(file, "video");
    db.prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', ?, ?, ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
    ).run(at, `tmdb:${movie.id}`, movie.title, file);
  }

  const running = postJson(app, "/api/library/metadata/refresh", {});
  await started;
  const summary = await callJson(app, "/api/library/metadata");
  assert.equal(summary.status, 200);
  const active = summary.body.activeRefresh;
  assert.ok(active, "the summary names the running refresh");
  assert.equal(active.source, "request");
  assert.equal(active.total, 2);
  assert.match(active.current?.name ?? "", /First Film/);

  const refused = await postJson(app, "/api/library/metadata/refresh", {});
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.details.code, "metadata-refresh-running");
  assert.match(refused.body.error.message, /already running/);

  release();
  const finished = await running;
  assert.equal(finished.status, 200);
  assert.equal(finished.body.complete, true);
  assert.equal(finished.body.nextOffset, null);
  const after = await callJson(app, "/api/library/metadata");
  assert.equal(after.body.activeRefresh, null);
});

test("a review candidate is listed and decided", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);

  // Remove the cached row so the accept path has to write the metadata itself.
  app.core.db().prepare("DELETE FROM subject_metadata WHERE catalog_key = ?").run(key);

  const pending = await callJson(app, "/api/library/review?state=pending");
  assert.equal(pending.status, 200);
  assert.equal(pending.body.candidates.length, 1);
  assert.equal(pending.body.candidates[0].originalTitle, "The Matrix");
  assert.equal(pending.body.candidates[0].overview, "A hacker learns the truth.");
  assert.equal(pending.body.candidates[0].posterPath, "/matrix.jpg");
  const id = pending.body.candidates[0].id;

  const accepted = await postJson(app, `/api/library/review/${id}/accept`, {
    reason: "the NFO names this id",
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.candidate.state, "accepted");
  assert.equal(accepted.body.candidate.decidedBy, "ui:local");

  const detail = await callJson(app, `/api/library/catalog/${encodeURIComponent(key)}`);
  assert.equal(detail.body.title.name, "The Matrix");
  assert.equal(detail.body.title.metadataState, "online");
  assert.equal(detail.body.title.overview, "A hacker learns the truth.");
  assert.equal(detail.body.title.poster.kind, "provider");
  assert.equal(detail.body.title.poster.path, "/matrix.jpg");

  assert.equal((await callJson(app, "/api/library/review?state=pending")).body.candidates.length, 0);
  assert.equal((await callJson(app, "/api/library/review?state=accepted")).body.candidates.length, 1);
});

test("the metadata summary counts cached titles and pending candidates", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  seed(app);

  const summary = await callJson(app, "/api/library/metadata");
  assert.equal(summary.status, 200);
  assert.equal(summary.body.counts.online, 1);
  assert.equal(summary.body.pendingCandidates, 1);
  assert.equal(summary.body.missingArtwork, 0);
  assert.ok(Array.isArray(summary.body.providers));
});

test("the metadata summary reports whether Fanart.tv is configured", async (t) => {
  const previous = process.env.FREEBOOTARR_FANARTTV_API_KEY;
  delete process.env.FREEBOOTARR_FANARTTV_API_KEY;
  const app = await startE2eApp();
  t.after(async () => {
    await app.close();
    if (previous === undefined) delete process.env.FREEBOOTARR_FANARTTV_API_KEY;
    else process.env.FREEBOOTARR_FANARTTV_API_KEY = previous;
  });

  const before = await callJson(app, "/api/library/metadata");
  const unconfigured = (before.body.providers as { id: string; available: boolean; reason: string | null }[])
    .find((provider) => provider.id === "fanarttv");
  assert.equal(unconfigured?.available, false);
  assert.match(unconfigured?.reason ?? "", /Fanart\.tv API key/);

  app.core.writeSettings(
    [{ key: "lookups.fanarttv_api_key", value: "fanart-test-key" }],
    "test",
  );
  const after = await callJson(app, "/api/library/metadata");
  const configured = (after.body.providers as { id: string; available: boolean; reason: string | null }[])
    .find((provider) => provider.id === "fanarttv");
  assert.deepEqual(configured, { id: "fanarttv", available: true, reason: null });
});

test("a metadata refresh reads local NFO and sidecar art before asking online", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const movieDir = path.join(app.stateDir, "movies", "The Matrix (1999)");
  fs.mkdirSync(movieDir, { recursive: true });
  const written = app.core.writeSettings(
    [{ key: "media.movie.library_root", value: path.join(app.stateDir, "movies") }],
    "test",
  );
  assert.equal(written.ok, true);
  const movie = path.join(movieDir, "The Matrix.mkv");
  fs.writeFileSync(movie, "video");
  fs.writeFileSync(
    path.join(movieDir, "movie.nfo"),
    [
      "<movie>",
      "  <title>The Matrix</title>",
      "  <year>1999</year>",
      "  <plot>A hacker learns the truth.</plot>",
      "  <uniqueid type=\"tmdb\">603</uniqueid>",
      "</movie>",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(movieDir, "poster.jpg"), "not-an-image");
  const db = app.core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
             'The Matrix', ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(at, movie);

  const applied = await postJson(app, "/api/library/metadata/refresh", { limit: 10 });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.written, 1);
  assert.equal(applied.body.local, 1);
  assert.equal(applied.body.write.enabled, false);

  const summary = await callJson(app, "/api/library/metadata");
  assert.equal(summary.body.counts.local, 1);
  const run = db
    .prepare("SELECT state FROM metadata_refresh_runs ORDER BY started_at DESC LIMIT 1")
    .get() as unknown as { state: string } | undefined;
  assert.equal(run?.state, "done");
  const aliases = db
    .prepare("SELECT provider, provider_id, kind FROM subject_aliases WHERE catalog_key = ?")
    .all(key) as unknown as { provider: string; provider_id: string; kind: string }[];
  assert.deepEqual(
    aliases.map((alias) => ({ ...alias })),
    [{ provider: "tmdb", provider_id: "603", kind: "movie" }],
  );

  const detail = await callJson(app, `/api/library/catalog/${encodeURIComponent(key)}`);
  assert.equal(detail.body.title.name, "The Matrix");
  assert.equal(detail.body.title.year, 1999);
  assert.equal(detail.body.title.metadataState, "local");
  assert.equal(detail.body.title.poster.kind, "local");
  assert.equal(detail.body.title.poster.path, path.join(movieDir, "poster.jpg"));

  const artwork = await fetch(
    `${app.base}/api/artwork/${encodeURIComponent(key)}/poster`,
  );
  assert.equal(artwork.status, 200);
  assert.equal(artwork.headers.get("content-type"), "image/jpeg");
  assert.equal(await artwork.text(), "not-an-image");
});

test("a metadata refresh rejects the discarded preview request before calling providers", async (t) => {
  let calls = 0;
  const app = await startE2eApp({
    env: { FREEBOOTARR_TMDB_API_KEY: "" },
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "tmdb",
            new core.TmdbProvider({
              apiKey: "test-key",
              requestIntervalMs: 0,
              cacheTtlMs: 0,
              fetch: async () => {
                calls += 1;
                return new Response(JSON.stringify({ results: [] }), {
                  status: 200,
                  headers: { "content-type": "application/json" },
                });
              },
            }),
          ],
        ]),
      },
    }),
  });
  t.after(() => app.close());
  const db = app.core.db();
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
             'The Matrix', '/library/The Matrix.mkv', 5, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(at);

  const preview = await postJson(app, "/api/library/metadata/refresh", { dryRun: true });
  assert.equal(preview.status, 400);
  assert.match(preview.body.error.message, /always saves its results/);
  assert.equal(calls, 0, "a preview is refused before any external lookup");
});

test("a metadata refresh follows through with NFO and artwork writes when the switch is on", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const libraryRoot = path.join(app.stateDir, "movies");
  const movieDir = path.join(libraryRoot, "The Matrix (1999)");
  fs.mkdirSync(movieDir, { recursive: true });
  const file = path.join(movieDir, "The Matrix.mkv");
  const nfoPath = path.join(movieDir, "movie.nfo");
  fs.writeFileSync(file, "video");
  fs.writeFileSync(
    nfoPath,
    [
      "<movie>",
      "  <title>The Matrix</title>",
      "  <year>1999</year>",
      "  <plot>A hacker learns the truth.</plot>",
      "  <uniqueid type=\"tmdb\">603</uniqueid>",
      "</movie>",
    ].join("\n"),
  );
  const db = app.core.db();
  app.core.writeSettings(
    [
      { key: "media.movie.library_root", value: libraryRoot },
      { key: "library.write_metadata", value: true },
    ],
    "test",
  );
  db.prepare(
    `INSERT INTO library_entries
       (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
        subject_name, path, size_bytes, placed_how, quality_json, components_json,
        revision_json, updated_at_ms)
     VALUES (epoch_ms(?), NULL, NULL, 'adopted', 'movie', 'movie', 'tmdb:603',
             'The Matrix', ?, 5, 'adopted', NULL, NULL, NULL, NULL)`,
  ).run(at, file);
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, sort_name, year, overview,
        provider, provider_id, poster_ref_json, backdrop_ref_json, details_json,
        artwork_refs_json, local_nfo_path, local_art_json, provenance_json, state,
        fetched_at_ms, updated_at_ms)
     VALUES (?, 'movie', 'movie', 'tmdb:603', 'The Matrix', NULL, 1999,
             'A hacker learns the truth.', 'tmdb', '603', NULL, NULL, ?,
             '[]', NULL, '[]', '{"name":"tmdb"}', 'online', epoch_ms(?), epoch_ms(?))`,
  ).run(
    key,
    JSON.stringify({ originalTitle: "The Matrix", genres: ["Action"], cast: [] }),
    at,
    at,
  );

  const refreshed = await postJson(app, "/api/library/metadata/refresh", { limit: 10 });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.equal(refreshed.body.skipped, 1, "the complete cached record is kept as-is");
  assert.equal(refreshed.body.write.enabled, true);
  assert.equal(refreshed.body.write.complete, true);
  assert.equal(refreshed.body.write.nextOffset, null);
  assert.equal(refreshed.body.write.pages, 1);
  assert.ok(
    refreshed.body.write.written >= 1,
    `the NFO write is counted on the same run: ${JSON.stringify(refreshed.body.write)}`,
  );
  assert.match(fs.readFileSync(nfoPath, "utf8"), /<tmdbid>603<\/tmdbid>/);
  const run = db
    .prepare("SELECT state, counts_json FROM metadata_refresh_runs ORDER BY started_at DESC LIMIT 1")
    .get() as unknown as { state: string; counts_json: string };
  assert.equal(run.state, "done");
  assert.ok((JSON.parse(run.counts_json) as { writeWritten: number }).writeWritten >= 1);
});

test("bad filters are refused before a query runs", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  assert.equal((await callJson(app, "/api/library/catalog?status=sometimes")).status, 400);
  assert.equal((await callJson(app, "/api/library/catalog?sort=wrong")).status, 400);
  assert.equal((await callJson(app, "/api/library/catalog?limit=0")).status, 200);
});

test("a review candidate can be re-searched and fresh pending matches are stored", async (t) => {
  const fakeFetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname.endsWith("/search/movie")) {
      return new Response(
        JSON.stringify({
          results: [
            { id: 603, title: "The Matrix", release_date: "1999-03-31" },
            { id: 604, title: "The Matrix Reloaded", release_date: "2003-05-15" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ status_message: "not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  const app = await startE2eApp({
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "tmdb",
            new core.TmdbProvider({
              apiKey: "test-research-key",
              fetch: fakeFetch,
              requestIntervalMs: 0,
              cacheTtlMs: 0,
            }),
          ],
        ]),
      },
    }),
  });
  t.after(() => app.close());
  seed(app);

  const pending = await callJson(app, "/api/library/review?state=pending");
  assert.equal(pending.status, 200);
  const id = pending.body.candidates[0].id;

  const dry = await postJson(app, `/api/library/review/${id}/search`, {
    dryRun: true,
    query: "Matrix",
    year: 1999,
  });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.dryRun, true);
  assert.equal(dry.body.found, 2);
  assert.equal(dry.body.written, 0);
  assert.equal((await callJson(app, "/api/library/review?state=pending")).body.candidates.length, 1);

  const applied = await postJson(app, `/api/library/review/${id}/search`, {
    query: "Matrix",
    year: 1999,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.found, 2);
  assert.equal(applied.body.written, 2);
  assert.equal(applied.body.warnings.length, 0);

  const after = await callJson(app, "/api/library/review?state=pending");
  assert.equal(after.body.candidates.length, 2);
  assert.ok(
    after.body.candidates.some(
      (candidate: { providerId: string; name: string }) =>
        candidate.providerId === "604" && candidate.name === "The Matrix Reloaded",
    ),
  );

  const refused = await postJson(app, `/api/library/review/${id}/search`, { query: "" });
  assert.equal(refused.status, 400);
  assert.equal((await postJson(app, "/api/library/review/9999/search", {})).status, 404);
});

test("re-search defaults to the library title and stores the original title, overview and poster", async (t) => {
  const queries: string[] = [];
  const fakeFetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname.endsWith("/search/tv")) {
      queries.push(url.searchParams.get("query") ?? "");
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 117648,
              name: "Clarksons gård",
              original_name: "Clarkson's Farm",
              first_air_date: "2021-06-11",
              overview: "A year on the farm.",
              poster_path: "/clarksons.jpg",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ status_message: "not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  const app = await startE2eApp({
    setup: (core) => ({
      metadata: {
        providers: new Map([
          [
            "tmdb",
            new core.TmdbProvider({
              apiKey: "test-research-key",
              fetch: fakeFetch,
              requestIntervalMs: 0,
              cacheTtlMs: 0,
            }),
          ],
        ]),
      },
    }),
  });
  t.after(() => app.close());
  app.core
    .db()
    .prepare(
      `INSERT INTO metadata_candidates
         (catalog_key, media_type, subject_name, provider, provider_id, kind, name, year,
          score, source, evidence_json, state, created_at_ms)
       VALUES ('tv:series:folder:clarksons-farm', 'tv', 'Clarksons Farm', 'tmdb', '117648',
               'series', 'Clarksons gård', 2021, 0, 'online', '{}', 'pending', epoch_ms(?))`,
    )
    .run(at);

  const pending = await callJson(app, "/api/library/review?state=pending");
  const id = pending.body.candidates[0].id;
  const applied = await postJson(app, `/api/library/review/${id}/search`, {});
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.query, "Clarksons Farm");
  assert.deepEqual(queries, ["Clarksons Farm"]);

  const after = await callJson(app, "/api/library/review?state=pending");
  const stored = after.body.candidates.find(
    (candidate: { providerId: string }) => candidate.providerId === "117648",
  );
  assert.equal(stored.originalTitle, "Clarkson's Farm");
  assert.equal(stored.overview, "A year on the farm.");
  assert.equal(stored.posterPath, "/clarksons.jpg");
  assert.equal(stored.score, 1);
});

test("a bounded backfill previews first, then turns tracking=all policies into wanted items", async (t) => {
  const app = await startE2eApp();
  t.after(() => app.close());
  const db = app.core.db();
  const movieKey = "movie:movie:tmdb:900";
  const tvKey = "tv:series:show-backfill";
  const insertPolicy = db.prepare(
    `INSERT INTO subject_policies
       (catalog_key, media_type, subject_kind, subject_id, tracking, favourite, priority,
        origin, reason, created_at_ms, updated_at_ms, updated_by)
     VALUES (?, ?, ?, ?, 'all', 0, 0, 'manual', NULL, epoch_ms(?), epoch_ms(?), 'test')`,
  );
  insertPolicy.run(movieKey, "movie", "movie", "tmdb:900", at, at);
  insertPolicy.run(tvKey, "tv", "series", "show-backfill", at, at);
  db.prepare(
    `INSERT INTO subject_metadata
       (catalog_key, media_type, subject_kind, subject_id, name, state, updated_at_ms)
     VALUES (?, 'movie', 'movie', 'tmdb:900', 'Backfill Film', 'local', epoch_ms(?))`,
  ).run(movieKey, at);

  const preview = await postJson(app, "/api/library/backfill", {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.runId, null);
  assert.equal(preview.body.scanned, 2);
  assert.equal(preview.body.wouldCreate, 1);
  assert.equal(preview.body.created, 0);
  assert.equal(preview.body.skipped, 1);
  assert.deepEqual(
    preview.body.items.map((item: { catalogKey: string; action: string; reason: string | null }) => [
      item.catalogKey,
      item.action,
      item.reason,
    ]),
    [
      [movieKey, "would-create", null],
      [tvKey, "skipped", "episode-inventory-required"],
    ],
  );
  assert.equal((await callJson(app, "/api/wanted?domainId=movie.feature")).body.items.length, 0);

  const applied = await postJson(app, "/api/library/backfill", {
    dryRun: false,
    mediaType: "movie",
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.dryRun, false);
  assert.equal(applied.body.created, 1);
  assert.equal(typeof applied.body.runId, "string");
  assert.equal(applied.body.items[0].action, "created");
  assert.equal(applied.body.items[0].subjectName, "Backfill Film");

  const wanted = await callJson(app, "/api/wanted?domainId=movie.feature");
  assert.equal(wanted.body.items.length, 1);
  assert.equal(wanted.body.items[0].subjectId, "tmdb:900");
  assert.equal(wanted.body.items[0].subjectKind, "movie");
  assert.equal(wanted.body.items[0].reason, "backfill");
  assert.equal(wanted.body.items[0].state, "wanted");

  const run = db
    .prepare("SELECT state, scope_json, counts_json FROM metadata_refresh_runs WHERE id = ?")
    .get(applied.body.runId) as { state: string; scope_json: string; counts_json: string };
  assert.equal(run.state, "done");
  assert.equal(JSON.parse(run.scope_json).kind, "library.backfill");
  assert.equal(JSON.parse(run.counts_json).created, 1);

  const events = await callJson(app, "/api/events?type=library.backfill.completed");
  assert.equal(events.status, 200);
  assert.equal(events.body.events.length >= 1, true);

  const again = await postJson(app, "/api/library/backfill", { dryRun: false });
  assert.equal(again.status, 200);
  assert.equal(again.body.created, 0);
  assert.equal(again.body.items.find((item: { catalogKey: string }) => item.catalogKey === movieKey).action, "exists");

  const badLimit = await postJson(app, "/api/library/backfill", { limit: 0 });
  assert.equal(badLimit.status, 400);
  const badKeys = await postJson(app, "/api/library/backfill", { catalogKeys: [""] });
  assert.equal(badKeys.status, 400);
});
